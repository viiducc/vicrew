import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Channel } from "../../../src/adapters/notify/types";
import { type ActionKind, Cards } from "../../../src/core/chat/cards";
import { deliverEvents } from "../../../src/core/events/deliver";
import { Inbox } from "../../../src/core/events/inbox";
import type { InboxEvent } from "../../../src/core/events/types";
import { Store } from "../../../src/core/state";
import { plain } from "../../../src/core/style";

const T0 = Date.UTC(2026, 11, 13, 3, 0, 0); // 10:00 in Vietnam
const SEC = 1000;
const HOUR = 3600 * SEC;

function rig(o: { dailyCap?: number; path?: string } = {}) {
  let store = new Store(o.path ?? ":memory:");
  let inbox = new Inbox(store);
  const sent: string[] = [];
  const logs: string[] = [];
  const summarized: string[][] = [];
  const st = { now: T0, down: false, refuse: "", kinds: ["reply", "ignore"] as ActionKind[] };
  let id = 0;
  const shown: { card: Card; key?: string }[] = [];
  const send = async (t: string) => {
    if (st.down || (st.refuse && t.includes(st.refuse))) return { ok: false, error: "down" };
    sent.push(plain(t));
    return { ok: true };
  };
  const first: Channel = {
    name: "zalo",
    split: (t) => [t],
    send,
    sendCard: async (card, x) => {
      shown.push({ card, ...x });
      return send(`${card.text}\n\n${card.url}`);
    },
  };
  const channels = [first];
  return {
    channels,
    shown,
    cards: () => new Cards(store, () => st.now),
    dump: () => JSON.stringify(store.db.query("SELECT card FROM cards").all()),
    sent,
    logs,
    summarized,
    st,
    add: (number: number, seenAt = st.now, over: Partial<InboxEvent> = {}) =>
      inbox.add(
        {
          key: `comment:${++id}`,
          kind: "pr_comment",
          repo: "o/web",
          number,
          title: `title ${number}`,
          url: `https://x/${number}`,
          author: "lan",
          authorIsBot: false,
          body: `private words ${number}`,
          createdAt: new Date(seenAt).toISOString(),
          ...over,
        },
        seenAt,
      ),
    reopen: () => {
      store.close();
      store = new Store(o.path ?? ":memory:");
      inbox = new Inbox(store);
    },
    run: () =>
      deliverEvents({
        inbox,
        store,
        channels,
        cards: new Cards(store, () => st.now),
        offer: () => st.kinds,
        summarizer: {
          summarize: async (texts) => {
            summarized.push(texts.map((t) => t.body));
            return { text: "sum", todo: [], excerpt: false };
          },
        },
        lang: "en",
        timezone: "Asia/Ho_Chi_Minh",
        dailyCap: o.dailyCap ?? 30,
        now: () => st.now,
        log: (m) => logs.push(m),
      }),
  };
}

test("an event waits 60 seconds, then is sent once, also after a restart", async () => {
  const r = rig({ path: join(mkdtempSync(join(tmpdir(), "vicrew-dl-")), "state.db") });
  r.add(1);
  r.st.now += 30 * SEC;
  await r.run();
  expect(r.sent).toEqual([]);
  r.reopen();
  r.st.now += 30 * SEC;
  await r.run();
  expect(r.sent).toEqual(["💬 title 1\nlan commented · web #1\n\nsum\n\nhttps://x/1"]);
  r.reopen();
  await r.run();
  expect(r.sent).toHaveLength(1);
});

test("events of one ticket or PR share a message; others get their own", async () => {
  const r = rig();
  r.add(1);
  r.add(1);
  r.add(1);
  r.add(2);
  r.add(1, r.st.now, { repo: "o/api" });
  r.st.now += 60 * SEC;
  await r.run();
  expect(r.sent.map((s) => s.split("\n")[1])).toEqual([
    "lan · 3 comments · web #1",
    "lan commented · web #2",
    "lan commented · api #1",
  ]);
  expect(r.summarized[0]).toHaveLength(3);
});

test("a thread that never settles is sent when its oldest event is 5 minutes old", async () => {
  const r = rig();
  for (let i = 0; i < 6; i++) {
    r.add(1);
    await r.run();
    expect(r.sent).toEqual([]);
    r.st.now += 50 * SEC;
  }
  await r.run();
  expect(r.sent).toHaveLength(1);
});

test("an approval without words is not summarized", async () => {
  const r = rig();
  r.add(1, r.st.now, { kind: "review_submitted", reviewState: "approved", body: "" });
  r.st.now += 60 * SEC;
  await r.run();
  expect(r.summarized).toEqual([]);
  expect(r.sent).toEqual(["✅ title 1\nlan approved · web #1\n\nhttps://x/1"]);
});

test("a failed send stops the round and is tried again; the log has no comment text", async () => {
  const r = rig();
  r.add(1);
  r.add(2);
  r.st.now += 60 * SEC;
  r.st.down = true;
  await r.run();
  expect(r.summarized).toHaveLength(1);
  expect(r.logs.join("\n")).toContain("down");
  expect(r.logs.join("\n")).not.toContain("private words");
  r.st.down = false;
  r.st.now += 120 * SEC;
  await r.run();
  expect(r.sent).toHaveLength(2);
});

test("past the daily cap events wait for a digest, at most one an hour; a new day starts over", async () => {
  const r = rig({ dailyCap: 2 });
  for (const n of [1, 2, 3]) r.add(n);
  r.st.now += 60 * SEC;
  await r.run();
  expect(r.sent.map((s) => s.slice(0, 2))).toEqual(["💬", "💬", "🗂️".slice(0, 2)]);
  r.add(4);
  r.st.now += 30 * 60 * SEC;
  await r.run();
  expect(r.sent).toHaveLength(3); // the last digest was half an hour ago
  r.st.now += 30 * 60 * SEC;
  await r.run();
  expect(r.sent).toHaveLength(4);
  expect(r.sent[3]).toBe("🗂️ 1 new update\n\n#4 title 4\nweb · lan · 1 comment\nhttps://x/4");
  r.st.now = T0 + 14 * HOUR + 60 * SEC; // 00:01 in Vietnam: digests did not use up the new day
  r.add(5, r.st.now - 60 * SEC);
  await r.run();
  expect(r.sent[4]).toStartWith("💬 title 5");
});

test("more than 10 threads at once, as after a night asleep, give one digest and no cards", async () => {
  const r = rig();
  for (let n = 1; n <= 40; n++) r.add(n);
  r.st.now += 60 * SEC;
  await r.run();
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.sent[0]).toStartWith("🗂️ 40 new updates");
  expect(r.summarized).toEqual([]);
  r.add(50);
  r.st.now += 60 * SEC;
  await r.run();
  expect(r.sent[1]).toStartWith("💬 title 50"); // the digest did not count toward the cap
});

test("a digest that cannot be sent is tried again on the next round", async () => {
  const r = rig();
  for (let n = 1; n <= 11; n++) r.add(n);
  r.st.now += 60 * SEC;
  r.st.down = true;
  await r.run();
  r.st.down = false;
  r.st.now += 120 * SEC;
  await r.run();
  expect(r.sent).toHaveLength(1);
});

test("while the chat is down each summary is asked for once, not on every poll", async () => {
  const r = rig();
  r.add(1);
  r.add(2);
  r.st.down = true;
  for (let i = 0; i < 720; i++) {
    r.st.now += 120 * SEC;
    await r.run();
  }
  expect(r.summarized.length).toBeLessThanOrEqual(2);
  r.st.down = false;
  r.st.now += HOUR;
  await r.run();
  expect(r.sent).toHaveLength(1); // a day late: one digest, not two old cards
  expect(r.sent[0]).toStartWith("🗂️ 2 new updates");
});

test("a card the chat always refuses does not hold back the others, and ends in a digest", async () => {
  const r = rig();
  for (const n of [1, 2, 3]) r.add(n);
  r.st.refuse = "lan commented · web #1";
  for (let i = 0; i < 60; i++) {
    r.st.now += 120 * SEC;
    await r.run();
    if (i === 1) expect(r.sent.map((s) => s.split("\n")[0])).toEqual(["💬 title 2", "💬 title 3"]);
  }
  expect(r.sent).toHaveLength(3);
  expect(r.sent[2]).toStartWith("🗂️ 1 new update");
});

test("a new comment on a card that failed is summarized with the rest", async () => {
  const r = rig();
  r.add(1);
  r.st.now += 60 * SEC;
  r.st.down = true;
  await r.run();
  r.st.down = false;
  r.add(1);
  r.st.now += 120 * SEC;
  await r.run();
  expect(r.summarized.at(-1)).toHaveLength(2);
  expect(r.sent[0]).toContain("lan · 2 comments · web #1");
});

test("a card has buttons, remembers where it was sent, and keeps both through a retry", async () => {
  const r = rig();
  const refs = ["m1"];
  r.channels.push({
    name: "discord",
    split: (t) => [t],
    send: async () => ({ ok: true }),
    sendCard: async () =>
      r.st.down ? { ok: false, error: "down" } : { ok: true, messageRef: refs.shift() as string },
  });
  r.add(1);
  r.st.now += 60 * SEC;
  r.st.down = true;
  await r.run();
  r.st.down = false;
  r.st.now += 120 * SEC;
  await r.run();
  expect(r.shown).toHaveLength(2);
  expect(r.shown[1]).toEqual(r.shown[0] as (typeof r.shown)[0]);
  expect(r.shown[0]?.card.buttons.map((b) => b.label)).toEqual(["Reply", "Ignore"]);
  const card = r.cards().byMessage("discord", "m1");
  expect(card?.id).toBe(r.shown[0]?.key as string);
  expect(card).toMatchObject({ repo: "o/web", number: 1, isPr: true });
  expect(card?.events[0]?.body).toBe("private words 1");
});

test("one working channel is enough; the other is logged and not sent old cards later", async () => {
  const r = rig();
  let got = 0;
  r.channels.push({
    name: "discord",
    split: (t) => [t],
    send: async () => ({ ok: true }),
    sendCard: async () => ({ ok: true, messageRef: `m${++got}` }),
  });
  r.add(1);
  r.st.now += 60 * SEC;
  r.st.down = true;
  await r.run();
  r.st.down = false;
  r.st.now += HOUR;
  await r.run();
  expect(got).toBe(1);
  expect(r.sent).toEqual([]);
  expect(r.logs.join()).toContain("not sent to zalo");
});

test("a card without buttons keeps no comment text", async () => {
  const r = rig();
  r.st.kinds = [];
  r.add(1);
  r.st.now += 60 * SEC;
  await r.run();
  expect(r.sent).toHaveLength(1);
  expect(r.dump()).not.toContain("private words");
});
