import { expect, test } from "bun:test";
import { GatewayRefused } from "../../../src/adapters/notify/discord/gateway";
import { ChatRefused } from "../../../src/adapters/notify/refused";
import { keepListening } from "../../../src/core/chat/listen";

test("a chat that breaks is started again, waiting longer; one that refuses us is left alone", async () => {
  const waits: number[] = [];
  const logs: string[] = [];
  let n = 0;
  const stop = new AbortController();
  await keepListening(
    "discord",
    async () => {
      if (++n === 4) return stop.abort();
      throw new Error("boom");
    },
    { signal: stop.signal, sleep: async (ms) => void waits.push(ms / 60_000), log: (m) => void logs.push(m) },
  );
  expect(waits).toEqual([5, 15, 15]);
  let m = 0;
  await keepListening(
    "discord",
    async () => {
      m++;
      throw new GatewayRefused("discord refused the bot token");
    },
    { signal: new AbortController().signal, sleep: async () => {}, log: (x) => void logs.push(x) },
  );
  expect(m).toBe(1);
  expect(logs.at(-1)).toContain("refused the bot token");
  let z = 0;
  await keepListening(
    "zalo",
    async () => {
      z++;
      throw new ChatRefused("no");
    },
    { signal: new AbortController().signal, sleep: async () => {}, log: () => {} },
  );
  expect(z).toBe(1);
});
