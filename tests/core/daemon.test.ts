import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Visual } from "../../src/adapters/visual/types";
import type { Profile } from "../../src/core/config";
import { acquireLock, runDaemon } from "../../src/core/daemon";
import { Store } from "../../src/core/state";

const profile = {
  name: "t",
  timezone: "Asia/Ho_Chi_Minh",
  language: "vi",
  report: { time: "07:00" },
} as unknown as Profile;
const vn = (d: number, h: number, m: number) => Date.UTC(2026, 11, d, h - 7, m);

function harness(startMs: number, sendReport: () => Promise<void>, visual?: Visual) {
  let now = startMs;
  const store = new Store(":memory:");
  const ac = new AbortController();
  const dir = mkdtempSync(join(tmpdir(), "vicrew-d-"));
  let ticks = 0;
  const sleep = async (ms: number) => {
    now += ms;
    ticks++;
    if (ticks >= 5) ac.abort();
  };
  const run = () =>
    runDaemon({
      profile,
      store,
      sendReport,
      now: () => now,
      sleep,
      signal: ac.signal,
      dir,
      ...(visual ? { visual } : {}),
    });
  return { run, store, dir };
}

test("daemon sends once after a simulated sleep past 07:00, not again on later ticks", async () => {
  let sent = 0;
  const h = harness(vn(12, 9, 0), async () => {
    sent++;
  });
  await h.run();
  expect(sent).toBe(1);
  expect(h.store.getKv("lastReportDate")).toBe("2026-12-12");
});

test("daemon does not send before the time", async () => {
  let sent = 0;
  const h = harness(vn(12, 6, 0), async () => {
    sent++;
  });
  await h.run();
  expect(sent).toBe(0);
});

test("daemon continues after sendReport throws and retries next tick", async () => {
  let calls = 0;
  const h = harness(vn(12, 9, 0), async () => {
    calls++;
    if (calls === 1) throw new Error("boom");
  });
  await h.run();
  expect(calls).toBe(2);
  expect(h.store.getKv("lastReportDate")).toBe("2026-12-12");
});

test("second daemon refuses with lock; stale pid file is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-l-"));
  expect(acquireLock(dir)).toBe(true);
  expect(acquireLock(dir, 99999999 as number)).toBe(false); // our pid is alive -> refuse
  const stale = mkdtempSync(join(tmpdir(), "vicrew-s-"));
  writeFileSync(join(stale, "vicrew.pid"), "2999999"); // not a live pid
  expect(acquireLock(stale)).toBe(true);
});

test("visual: working then idle around a report, blocked on failure", async () => {
  const states: string[] = [];
  const visual: Visual = {
    setState: (_r, s) => {
      states.push(s);
    },
  };
  let n = 0;
  const h = harness(
    vn(12, 9, 0),
    async () => {
      if (n++ === 0) throw new Error("x");
    },
    visual,
  );
  await h.run();
  expect(states.slice(0, 4)).toEqual(["working", "blocked", "working", "idle"]);
});
