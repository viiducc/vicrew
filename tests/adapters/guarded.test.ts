import { expect, test } from "bun:test";
import { GuardedNotifier } from "../../src/adapters/notify/guarded";
import type { Notifier } from "../../src/adapters/notify/types";
import { Store } from "../../src/core/state";

const DAY = 24 * 3600 * 1000;
function setup(cap = 20, failFirst = false) {
  const sent: string[] = [];
  let fail = failFirst;
  const inner: Notifier = {
    async send(t) {
      if (fail) {
        fail = false;
        return { ok: false, error: "down" };
      }
      sent.push(t);
      return { ok: true };
    },
  };
  let now = Date.UTC(2026, 11, 13, 1, 0, 0);
  const g = new GuardedNotifier(inner, new Store(":memory:"), { dailyCap: cap, now: () => now });
  return {
    g,
    sent,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("identical text within 24h is not re-sent (ok, skipped)", async () => {
  const { g, sent, advance } = setup();
  expect((await g.send("hello")).ok).toBe(true);
  advance(3600_000);
  expect((await g.send("hello")).ok).toBe(true);
  expect(sent).toEqual(["hello"]);
});

test("same text after 24h is sent", async () => {
  const { g, sent, advance } = setup();
  await g.send("hello");
  advance(DAY + 1);
  await g.send("hello");
  expect(sent).toEqual(["hello", "hello"]);
});

test("message over the daily cap is dropped with ok:false 'daily cap'", async () => {
  const { g, sent } = setup(2);
  await g.send("a");
  await g.send("b");
  const r = await g.send("c");
  expect(r.ok).toBe(false);
  expect(r.error).toContain("daily cap");
  expect(sent).toEqual(["a", "b"]);
});

test("cap counter resets next day", async () => {
  const { g, sent, advance } = setup(1);
  await g.send("a");
  expect((await g.send("b")).ok).toBe(false);
  advance(DAY);
  expect((await g.send("c")).ok).toBe(true);
  expect(sent).toEqual(["a", "c"]);
});

test("failed send is not recorded as sent (retry allowed) and does not use the cap", async () => {
  const { g, sent } = setup(1, true);
  expect((await g.send("x")).ok).toBe(false);
  expect((await g.send("x")).ok).toBe(true);
  expect(sent).toEqual(["x"]);
});

test("multi-part: a failure after part 1 resumes at part 2 on retry (no duplicate part 1), and each part counts toward the cap", async () => {
  const sent: string[] = [];
  let failPart2 = true;
  const inner: Notifier = {
    async send(t) {
      if (t === "part2" && failPart2) {
        failPart2 = false;
        return { ok: false, error: "down" };
      }
      sent.push(t);
      return { ok: true };
    },
  };
  const store = new Store(":memory:");
  const g = new GuardedNotifier(inner, store, {
    dailyCap: 20,
    now: () => Date.UTC(2026, 11, 13),
    split: () => ["part1", "part2", "part3"],
  });
  expect((await g.send("whole")).ok).toBe(false);
  expect(sent).toEqual(["part1"]);
  expect((await g.send("whole")).ok).toBe(true);
  expect(sent).toEqual(["part1", "part2", "part3"]);
  expect(store.getKv("notify:count:2026-12-13")).toBe("3");
});

test("sends started together go one at a time: the cap holds, and a failed one does not block the next", async () => {
  const { g, sent } = setup(1, true);
  const r = await Promise.all([g.send("a"), g.send("b"), g.send("c")]);
  expect(r.map((x) => x.ok)).toEqual([false, true, false]);
  expect(r[2]?.error).toContain("daily cap");
  expect(sent).toEqual(["b"]);
});
