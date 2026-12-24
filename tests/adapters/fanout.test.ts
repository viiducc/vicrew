import { expect, test } from "bun:test";
import { FanOut } from "../../src/adapters/notify/fanout";
import { GuardedNotifier } from "../../src/adapters/notify/guarded";
import type { Notifier } from "../../src/adapters/notify/types";
import { Store } from "../../src/core/state";

const target = (error?: string) => {
  const sent: string[] = [];
  const n: Notifier = {
    send: async (t) => {
      if (error) return { ok: false, error };
      sent.push(t);
      return { ok: true };
    },
  };
  return { n, sent };
};

test("a message reaches every channel; one that fails is logged by name and does not spoil the rest", async () => {
  const [a, b] = [target("down"), target()];
  const logs: string[] = [];
  const f = new FanOut(
    [
      { name: "zalo", to: a.n },
      { name: "discord", to: b.n },
    ],
    (m) => logs.push(m),
  );
  expect(await f.send("hi")).toEqual({ ok: true });
  expect(b.sent).toEqual(["hi"]);
  expect(logs).toEqual(["zalo: message not sent: down"]);
});

test("when every channel fails, the send fails with both reasons", async () => {
  const f = new FanOut(
    [
      { name: "zalo", to: target("down").n },
      { name: "discord", to: target("401").n },
    ],
    () => {},
  );
  expect(await f.send("hi")).toEqual({ ok: false, error: "zalo: down; discord: 401" });
});

test("channels that share a store each send the same text once", async () => {
  const store = new Store(":memory:");
  const [a, b] = [target(), target()];
  const zalo = new GuardedNotifier(a.n, store, { dailyCap: 5 });
  const discord = new GuardedNotifier(b.n, store, { dailyCap: 5, prefix: "discord:" });
  for (const g of [zalo, discord, zalo, discord]) await g.send("report");
  expect([a.sent, b.sent]).toEqual([["report"], ["report"]]);
});
