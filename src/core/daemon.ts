import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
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

export function acquireLock(dir: string, pid = process.pid): boolean {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, "vicrew.pid");
  if (existsSync(file)) {
    const other = Number(readFileSync(file, "utf8").trim());
    if (Number.isInteger(other) && other > 0 && alive(other)) return false;
  }
  writeFileSync(file, String(pid));
  return true;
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
};

const TICK_MS = 60_000;

export async function runDaemon(d: DaemonDeps): Promise<void> {
  const now = d.now ?? Date.now;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const visual = d.visual ?? new NoopVisual();
  const log = d.log ?? ((m: string) => console.log(`${new Date().toISOString()} ${m}`));

  while (!d.signal?.aborted) {
    const t = now();
    const due = shouldSendDailyReport(t, {
      tz: d.profile.timezone,
      time: d.profile.report.time,
      ...(d.store.getKv("lastReportDate") ? { lastSentDate: d.store.getKv("lastReportDate") as string } : {}),
    });
    if (due) {
      visual.setState("reporter", "working", "daily report");
      try {
        await d.sendReport();
        d.store.setKv("lastReportDate", localDate(t, d.profile.timezone));
        visual.setState("reporter", "idle");
        log("daily report sent");
      } catch (e) {
        visual.setState("reporter", "blocked", "daily report failed");
        log(`daily report failed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    await sleep(TICK_MS);
  }
}
