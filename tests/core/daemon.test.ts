import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Visual } from "../../src/adapters/visual/types";
import type { Profile } from "../../src/core/config";
import { acquireLock, releaseLock, runDaemon } from "../../src/core/daemon";
import { Store } from "../../src/core/state";

const profile = {
  name: "t",
  timezone: "Asia/Ho_Chi_Minh",
  language: "vi",
  report: { time: "07:00" },
} as unknown as Profile;
const vn = (d: number, h: number, m: number) => Date.UTC(2026, 11, d, h - 7, m);

function harness(
  startMs: number,
  sendReport: () => Promise<void>,
  o: {
    ticks?: number;
    visual?: Visual;
    profile?: Profile;
    reportTimeoutMs?: number;
    work?: () => Promise<void>;
    workEveryTicks?: number;
    review?: () => Promise<void>;
    events?: () => Promise<void>;
    reminders?: () => Promise<void>;
    chat?: (signal: AbortSignal) => Promise<void>;
    onLastTick?: () => void;
    logs?: string[];
  } = {},
) {
  let now = startMs;
  const store = new Store(":memory:");
  const ac = new AbortController();
  const dir = mkdtempSync(join(tmpdir(), "vicrew-d-"));
  let ticks = 0;
  const max = o.ticks ?? 5;
  const sleep = async (ms: number) => {
    now += ms;
    ticks++;
    await Bun.sleep(0); // let jobs that run next to the ticker finish
    if (ticks >= max) {
      o.onLastTick?.();
      ac.abort();
    }
  };
  const run = () =>
    runDaemon({
      profile: o.profile ?? profile,
      store,
      sendReport,
      now: () => now,
      sleep,
      signal: ac.signal,
      dir,
      log: (m) => void o.logs?.push(m),
      ...(o.visual ? { visual: o.visual } : {}),
      ...(o.reportTimeoutMs ? { reportTimeoutMs: o.reportTimeoutMs } : {}),
      ...(o.work ? { work: o.work, workEveryTicks: o.workEveryTicks ?? 1 } : {}),
      ...(o.review ? { review: o.review, reviewEveryTicks: 1 } : {}),
      ...(o.events ? { events: o.events } : {}),
      ...(o.reminders ? { reminders: o.reminders, remindersEveryTicks: 2 } : {}),
      ...(o.chat ? { chat: o.chat } : {}),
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
  await harness(vn(12, 6, 0), async () => {
    sent++;
  }).run();
  expect(sent).toBe(0);
});

test("a failed report is NOT retried on the next 60s tick", async () => {
  let calls = 0;
  await harness(
    vn(12, 9, 0),
    async () => {
      calls++;
      throw new Error("boom");
    },
    { ticks: 5 },
  ).run();
  expect(calls).toBe(1);
});

test("a failed report is retried after the 5 minute backoff and then succeeds", async () => {
  let calls = 0;
  const h = harness(
    vn(12, 9, 0),
    async () => {
      if (calls++ === 0) throw new Error("boom");
    },
    { ticks: 6 },
  );
  await h.run();
  expect(calls).toBe(2);
  expect(h.store.getKv("lastReportDate")).toBe("2026-12-12");
});

test("after 3 failed attempts the daemon gives up for the day and records an event", async () => {
  let calls = 0;
  const h = harness(
    vn(12, 9, 0),
    async () => {
      calls++;
      throw new Error("boom");
    },
    { ticks: 200 },
  );
  await h.run();
  expect(calls).toBe(3);
  expect(h.store.eventsBetween(0, Date.now() * 2).some((e) => e.kind === "report_failed")).toBe(true);
});

test("a send that never finishes is cut off by the report timeout", async () => {
  const h = harness(vn(12, 9, 0), () => new Promise<void>(() => {}), { ticks: 1, reportTimeoutMs: 20 });
  await h.run();
  expect(h.store.getKv("lastReportDate")).toBeUndefined();
});

test("an invalid timezone does not crash the daemon loop", async () => {
  const bad = { ...profile, timezone: "Not/AZone" } as Profile;
  await expect(harness(vn(12, 9, 0), async () => {}, { profile: bad }).run()).resolves.toBeUndefined();
});

test("lock: second daemon refuses while a live vicrew holds it", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-l-"));
  expect(acquireLock(dir, process.pid, () => true)).toBe(true); // a live pid holds it
  expect(acquireLock(dir, 2222, () => true)).toBe(false);
});

test("lock: a pid file naming our own pid, a dead pid, or a non-vicrew process is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-l-"));
  writeFileSync(join(dir, "vicrew.pid"), String(process.pid));
  expect(acquireLock(dir, process.pid, () => true)).toBe(true); // own pid (reboot reuse)
  writeFileSync(join(dir, "vicrew.pid"), String(process.pid)); // alive, but not vicrew
  expect(acquireLock(dir, 4242, () => false)).toBe(true);
  writeFileSync(join(dir, "vicrew.pid"), "2999999"); // not alive at all
  expect(acquireLock(dir, 4243, () => true)).toBe(true);
});

test("releaseLock removes the pid file only if it is ours", () => {
  const dir = mkdtempSync(join(tmpdir(), "vicrew-l-"));
  acquireLock(dir, 31337, () => false);
  releaseLock(dir, 99);
  expect(existsSync(join(dir, "vicrew.pid"))).toBe(true);
  releaseLock(dir, 31337);
  expect(existsSync(join(dir, "vicrew.pid"))).toBe(false);
});

test("visual: working then idle around a report, blocked on failure", async () => {
  const states: string[] = [];
  const visual: Visual = {
    setState: (_r, s) => {
      states.push(s);
    },
  };
  let n = 0;
  await harness(
    vn(12, 9, 0),
    async () => {
      if (n++ === 0) throw new Error("x");
    },
    { ticks: 6, visual },
  ).run();
  expect(states.slice(0, 4)).toEqual(["working", "blocked", "working", "idle"]);
});

test("work runs every N ticks, and a work failure never stops the daemon or the report", async () => {
  let works = 0;
  let sent = 0;
  const h = harness(
    vn(12, 9, 0),
    async () => {
      sent++;
    },
    {
      ticks: 7,
      work: async () => {
        works++;
        throw new Error("work boom");
      },
      workEveryTicks: 3,
    },
  );
  await h.run();
  expect(works).toBe(3); // ticks 1, 4, 7
  expect(sent).toBe(1);
});

test("a long work job does not hold back events or the daily report", async () => {
  let events = 0;
  let sent = 0;
  let release = () => {};
  const h = harness(vn(12, 6, 58), async () => void sent++, {
    ticks: 6,
    work: () =>
      new Promise<void>((r) => {
        release = r;
      }),
    events: async () => void events++,
    onLastTick: () => release(),
  });
  await h.run();
  expect(events).toBe(3); // ticks 1, 3, 5
  expect(sent).toBe(1);
});

test("a job still running is not started twice, and a missed turn starts right after it ends", async () => {
  let ticks = 0;
  const starts: number[] = [];
  let release = () => {};
  const h = harness(vn(12, 6, 0), async () => {}, {
    ticks: 6,
    work: () => {
      starts.push(ticks);
      return starts.length === 1
        ? new Promise<void>((r) => {
            release = r;
          })
        : Promise.resolve();
    },
    workEveryTicks: 3, // due on ticks 1 and 4
    events: async () => {
      ticks += 2;
      if (ticks === 6) release(); // during tick 5, so tick 6 picks up the missed turn
    },
  });
  await h.run();
  expect(starts).toHaveLength(2);
});

test("work and review never overlap", async () => {
  let running = 0;
  let most = 0;
  const job = async () => {
    most = Math.max(most, ++running);
    await Bun.sleep(3);
    running--;
  };
  await harness(vn(12, 6, 0), async () => {}, { ticks: 8, work: job, review: job }).run();
  expect(most).toBe(1);
  expect(running).toBe(0); // the daemon waits for running jobs before it ends
});

test("a failing job is logged by name and runs again", async () => {
  let n = 0;
  const logs: string[] = [];
  await harness(vn(12, 6, 0), async () => {}, {
    ticks: 3,
    logs,
    events: async () => {
      n++;
      throw new Error("boom");
    },
  }).run();
  expect(n).toBe(2);
  expect(logs.filter((l) => l.includes("events") && l.includes("boom"))).toHaveLength(2);
});

test("the chat listens from the start, also during a long job, and stops with the daemon", async () => {
  let release = () => {};
  const seen: string[] = [];
  const h = harness(vn(12, 9, 0), async () => {}, {
    work: () =>
      new Promise<void>((r) => {
        release = r;
      }),
    chat: (signal) =>
      new Promise<void>((_, reject) => {
        seen.push("start");
        signal.addEventListener("abort", () => {
          seen.push("stop");
          reject(new Error("over"));
        });
      }),
    onLastTick: () => release(),
  });
  await h.run();
  expect(seen).toEqual(["start", "stop"]);
});

test("reminders run next to the other jobs at their own pace", async () => {
  let n = 0;
  const h = harness(vn(13, 1, 0), async () => {}, {
    ticks: 5,
    work: () => new Promise((r) => setTimeout(r, 20)),
    reminders: async () => void n++,
  });
  await h.run();
  expect(n).toBe(3); // ticks 1, 3, 5
});
