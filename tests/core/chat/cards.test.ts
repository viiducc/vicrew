import { expect, test } from "bun:test";
import { Cards } from "../../../src/core/chat/cards";
import { renderCard } from "../../../src/core/chat/offer";
import type { InboxEvent } from "../../../src/core/events/types";
import { Store } from "../../../src/core/state";

const DAY = 24 * 3600_000;
const event: InboxEvent = {
  key: "comment:1",
  kind: "pr_comment",
  repo: "o/web",
  number: 128,
  title: "t",
  url: "https://x/1",
  author: "lan",
  authorIsBot: false,
  body: "private words",
  createdAt: "2026-12-13T00:00:00Z",
};
function rig() {
  const store = new Store(":memory:");
  const st = { now: 1_000_000 };
  const cards = new Cards(store, () => st.now);
  const make = () =>
    cards.create(
      { repo: "o/web", number: 128, isPr: true, text: "hello", url: "https://x/1", events: [event] },
      ["fix", "reply", "ignore"],
    );
  return { store, st, cards, make };
}

test("ids are random, short enough for a nonce, and say nothing about the target", () => {
  const { make } = rig();
  const [a, b] = [make(), make()];
  expect(a.card.id).toMatch(/^[0-9a-f]{16}$/);
  const ids = [...a.actions, ...b.actions].map((x) => x.id);
  expect(new Set(ids).size).toBe(6);
  for (const id of ids) expect(id).toMatch(/^[\w-]{22}$/);
});

test("an action is begun by one caller only, and can be opened again with its text", () => {
  const { cards, make } = rig();
  const id = make().actions[1]?.id as string;
  expect(cards.begin(id, "my reply")).toBe(true);
  expect(cards.begin(id)).toBe(false);
  expect(cards.interrupted().map((a) => a.id)).toEqual([id]);
  cards.finish(id, "open", "GitHub said no");
  expect(cards.action(id)).toMatchObject({ state: "open", text: "my reply", result: "GitHub said no" });
  expect(cards.begin(id)).toBe(true);
  expect(cards.action(id)?.text).toBe("my reply");
  cards.finish(id, "done", "sent");
  expect(cards.begin(id)).toBe(false);
  expect(cards.interrupted()).toEqual([]);
});

test("a message leads back to its card, per channel", () => {
  const { cards, make } = rig();
  const { card } = make();
  cards.sentAs(card.id, "discord", "m1");
  cards.sentAs(card.id, "discord", "m1");
  expect(cards.messages(card.id)).toEqual([{ channel: "discord", ref: "m1" }]);
  expect(cards.byMessage("discord", "m1")?.events[0]?.body).toBe("private words");
  expect(cards.byMessage("zalo", "m1")).toBeUndefined();
});

test("the newest card of a number is found, wherever it lives", () => {
  const { cards, make, st } = rig();
  make();
  st.now += 1;
  const last = make();
  expect(cards.newest(128)?.id).toBe(last.card.id);
  expect(cards.newest(7)).toBeUndefined();
});

test("after 7 days a button is dead and nothing anyone wrote is left", () => {
  const { store, st, cards, make } = rig();
  const { card, actions } = make();
  const id = actions[1]?.id as string;
  cards.begin(id, "my reply");
  cards.sentAs(card.id, "discord", "m1");
  st.now += 7 * DAY;
  cards.prune();
  expect(cards.action(id)).toBeDefined();
  st.now += 1;
  expect(cards.action(id)).toBeUndefined();
  expect(cards.begin(id)).toBe(false);
  cards.prune();
  const all = ["cards", "card_messages", "actions"].flatMap((t) =>
    store.db.query(`SELECT * FROM ${t}`).all(),
  );
  expect(all).toEqual([]);
});

test("a card shows what is still open and what came of the rest", () => {
  const { cards, make } = rig();
  const { card, actions } = make();
  cards.begin(actions[1]?.id as string);
  cards.finish(actions[1]?.id as string, "done", "✅ sent");
  const c = renderCard(card, cards.actions(card.id), "vi");
  expect(c).toMatchObject({ text: "hello", foot: "✅ sent" });
  expect(c.url).toBe("https://x/1");
  expect(c.buttons.map((b) => b.label)).toEqual(["Sửa", "Bỏ qua"]);
  expect(renderCard(card, actions, "en").buttons.map((b) => b.label)).toEqual(["Fix", "Reply", "Ignore"]);
});
