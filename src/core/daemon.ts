import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NoopVisual } from "../adapters/visual/noop";
import type { Visual } from "../adapters/visual/types";
import type { Profile } from "./config";
import { localDate, shouldSendDailyReport } from "./schedule";
import type { Store } from "./state";

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** True when the process with this pid looks like a vicrew daemon (guards against pid reuse after a reboot). */
function looksLikeVicrew(pid: number): boolean {
  const r = Bun.spawnSync(["ps", "-p", String(pid), "-o", "command="]);
  return r.exitCode === 0 && /vicrew|cli\.ts/.test(r.stdout.toString());
}

/** Whether a daemon of the profile in `dir` runs now. */
export function isRunning(dir: string): boolean {
  const file = join(dir, "vicrew.pid");
  const pid = existsSync(file) ? Number(readFileSync(file, "utf8").trim()) : 0;
  return Number.isInteger(pid) && pid > 0 && alive(pid) && looksLikeVicrew(pid);
}

export function acquireLock(
  dir: string,
  pid = process.pid,
  isVicrew: (pid: number) => boolean = looksLikeVicrew,
): boolean {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "vicrew.pid");
  if (existsSync(file)) {
    const other = Number(readFileSync(file, "utf8").trim());
    const heldByOther =
      Number.isInteger(other) && other > 0 && other !== pid && alive(other) && isVicrew(other);
    if (heldByOther) return false;
  }
  writeFileSync(file, String(pid));
  return true;
}

export function releaseLock(dir: string, pid = process.pid): void {
  const file = join(dir, "vicrew.pid");
  try {
    if (Number(readFileSync(file, "utf8").trim()) === pid) rmSync(file);
  } catch {
    /* nothing to release */
  }
}

export type DaemonDeps = {
  profile: Profile;
  store: Store;
  sendReport: () => Promise<void>;
  dir: string;
  visual?: Visual;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  signal?: AbortSignal;
  log?: (msg: string) => void;
  reportTimeoutMs?: number;
  work?: () => Promise<void>;
  workEveryTicks?: number;
  review?: () => Promise<void>;
  reviewEveryTicks?: number;
  events?: () => Promise<void>;
  eventsEveryTicks?: number;
  reminders?: () => Promise<void>;
  remindersEveryTicks?: number;
  /** Listens to the chats until the signal aborts, next to every other job. */
  chat?: (signal: AbortSignal) => Promise<void>;
};

const TICK_MS = 60_000;
const BACKOFF_MS = [5 * 60_000, 15 * 60_000]; // after failure 1 and 2; failure 3 gives up for the day
const MAX_ATTEMPTS = 3;

type FailState = { date: string; n: number; nextAt: number; gaveUp: boolean };

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, rej) => {
    timer = setTimeout(() => rej(new Error(`report timed out after ${ms} ms`)), ms);
  });
  return Promise.race([p, timeout]).finally(() => clearTimeout(timer));
}

/**
 * One 60-second ticker that starts each due job without waiting for the others. A job never overlaps
 * itself; one that comes due while it runs starts at the first tick after it ends.
 */
export async function runDaemon(d: DaemonDeps): Promise<void> {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const visual = d.visual ?? new NoopVisual();
  const log = d.log ?? ((m: string) => console.log(`${new Date().toISOString()} ${m}`));
  const timeoutMs = d.reportTimeoutMs ?? 300_000;

  const report = async () => {
    const t = now();
    const today = localDate(t, d.profile.timezone);
    const lastSent = d.store.getKv("lastReportDate");
    const due = shouldSendDailyReport(t, {
      tz: d.profile.timezone,
      time: d.profile.report.time,
      ...(lastSent ? { lastSentDate: lastSent } : {}),
    });
    const raw = d.store.getKv("report:fail");
    const fail: FailState =
      raw && (JSON.parse(raw) as FailState).date === today
        ? (JSON.parse(raw) as FailState)
        : { date: today, n: 0, nextAt: 0, gaveUp: false };
    if (!due || fail.gaveUp || t < fail.nextAt) return;

    visual.setState("reporter", "working", "daily report");
    try {
      await withTimeout(d.sendReport(), timeoutMs);
      d.store.setKv("lastReportDate", today);
      d.store.setKv("report:fail", "");
      visual.setState("reporter", "idle");
      log("daily report sent");
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      fail.n += 1;
      visual.setState("reporter", "blocked", "daily report failed");
      if (fail.n >= MAX_ATTEMPTS) {
        fail.gaveUp = true;
        d.store.addEvent({ ts: t, kind: "report_failed", detail: msg });
        log(`daily report failed ${fail.n} times, giving up for ${today}: ${msg}`);
      } else {
        fail.nextAt = t + (BACKOFF_MS[fail.n - 1] ?? BACKOFF_MS[BACKOFF_MS.length - 1] ?? 0);
        log(`daily report failed (attempt ${fail.n}), retrying later: ${msg}`);
      }
      d.store.setKv("report:fail", JSON.stringify(fail));
    }
  };

  type Part = { name: string; every: number; run: () => Promise<void>; due: boolean };
  const part = (name: string, run: (() => Promise<void>) | undefined, every = 2): Part[] =>
    run ? [{ name, every, run, due: false }] : [];
  // the parts of one lane run one after another: work and review both write to GitHub, so they share one
  const lanes: { parts: Part[]; running?: Promise<void> }[] = [
    { parts: part("report", report, 1) },
    { parts: [...part("work", d.work, d.workEveryTicks), ...part("review", d.review, d.reviewEveryTicks)] },
    { parts: part("events", d.events, d.eventsEveryTicks) },
    { parts: part("reminders", d.reminders, d.remindersEveryTicks) },
  ];
  const runParts = async (parts: Part[]) => {
    for (const p of parts) {
      try {
        await p.run();
      } catch (e) {
        log(`${p.name} tick error: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  };

  const chatStop = new AbortController();
  d.signal?.addEventListener("abort", () => chatStop.abort());
  void d
    .chat?.(chatStop.signal)
    .catch((e) => log(`chat stopped: ${e instanceof Error ? e.message : String(e)}`));

  for (let tick = 0; !d.signal?.aborted; tick++) {
    for (const lane of lanes) {
      for (const p of lane.parts) if (tick % p.every === 0) p.due = true;
      const due = lane.parts.filter((p) => p.due);
      if (lane.running || due.length === 0) continue;
      for (const p of due) p.due = false;
      lane.running = runParts(due).finally(() => {
        lane.running = undefined;
      });
    }
    await sleep(TICK_MS);
  }
  await Promise.all(lanes.map((l) => l.running));
}
