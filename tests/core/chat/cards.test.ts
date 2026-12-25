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

test("codes run A1..A99, B1 and skip I, L and O; after the last one they start over", () => {
  const { cards, make, store } = rig();
  const codes = Array.from({ length: 100 }, () => make().card.code);
  expect([codes[0], codes[98], codes[99]]).toEqual(["A1", "A99", "B1"]);
  const letters = new Set<string>();
  for (let i = 0; i < 23; i++) {
    store.setKv("chat:code", String(i * 99));
    letters.add(make().card.code?.[0] ?? "");
  }
  expect([...letters].join("")).toBe("ABCDEFGHJKMNPQRSTUVWXYZ");
  store.setKv("chat:code", String(23 * 99));
  expect(make().card.code).toBe("A1");
  const plain = { repo: "o/web", number: 1, isPr: true, text: "t", url: "", events: [] };
  expect(cards.create(plain, []).card.code).toBeUndefined(); // nothing to pick
});

test("a code finds its newest card in any case, until it is 7 days old", () => {
  const { cards, make, st, store } = rig();
  make();
  store.setKv("chat:code", "0");
  st.now += 1;
  const { card } = make();
  expect(cards.byCode("a1")?.id).toBe(card.id);
  expect(cards.byCode("B7")).toBeUndefined();
  st.now += 7 * DAY + 1;
  expect(cards.byCode("A1")).toBeUndefined();
});

test("openSince leaves out other chats, cards with only ignore open, and cards outside the window", () => {
  const { cards, make, st } = rig();
  const t0 = st.now;
  const sent = (channel: "zalo" | "discord" = "zalo") => {
    st.now += 10;
    const x = make();
    cards.sentAs(x.card.id, channel, `m${st.now}`);
    return x;
  };
  const early = sent();
  const a = sent();
  const used = sent();
  for (const k of [0, 1]) cards.finish(used.actions[k]?.id as string, "done");
  sent("discord");
  make(); // never arrived
  const b = sent();
  const late = sent();
  const got = cards.openSince("zalo", early.card.createdAt + 1, late.card.createdAt - 1);
  expect(got.map((c) => c.id)).toEqual([b.card.id, a.card.id]);
  expect(t0).toBeLessThan(early.card.createdAt);
});

test("a number keeps its action after another one was used", () => {
  const { cards, make } = rig();
  const { card, actions } = make();
  cards.finish(actions[0]?.id as string, "done");
  const c = renderCard(card, cards.actions(card.id), "en");
  expect(c.buttons.map((b) => [b.n, b.label])).toEqual([
    [2, "Reply"],
    [3, "Ignore"],
  ]);
  expect(c.code).toBe("A1");
});

test("a card with nothing but Ignore left has no code to show", () => {
  const { cards, make } = rig();
  const { card, actions } = make();
  for (const i of [0, 1]) cards.finish(actions[i]?.id as string, "done");
  const c = renderCard(card, cards.actions(card.id), "en");
  expect(c.code).toBeUndefined();
  expect(c.buttons.map((b) => b.label)).toEqual(["Ignore"]);
});

test("a button says whether its action takes words", () => {
  const cards = new Cards(new Store(":memory:"), () => 1);
  const { card, actions } = cards.create(
    { repo: "o/r", number: 1, isPr: false, text: "t", url: "u", events: [] },
    ["take", "reply", "learn", "ignore"],
  );
  expect(renderCard(card, actions, "en").buttons.map((b) => b.words)).toEqual([
    undefined,
    "needed",
    "optional",
    undefined,
  ]);
});
