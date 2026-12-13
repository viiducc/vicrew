import type { Tracker } from "../adapters/tracker/types";
import type { Vcs } from "../adapters/vcs/types";
import type { Profile } from "./config";
import { buildReport, pickNextItems, renderReport } from "./report";
import { localDate, startOfLocalDay } from "./schedule";
import type { Store } from "./state";

export type GenerateDeps = { profile: Profile; tracker: Tracker; vcs: Vcs; store: Store };

async function safe<T>(f: () => Promise<T>): Promise<T | null> {
  try {
    return await f();
  } catch {
    return null;
  }
}

export async function generateReport(d: GenerateDeps, nowMs: number): Promise<string> {
  const tz = d.profile.timezone;
  const startToday = startOfLocalDay(nowMs, tz);
  const startYesterday = startOfLocalDay(startToday - 1, tz);
  const sinceIso = new Date(startYesterday).toISOString();
  const inYesterday = (iso?: string) => !!iso && Date.parse(iso) < startToday;

  const [merged, closed, openPrs, open] = await Promise.all([
    safe(() => d.vcs.listMergedSince(sinceIso)),
    safe(() => d.tracker.listClosedSince(sinceIso)),
    safe(() => d.vcs.listOpenPrs()),
    safe(() => d.tracker.listOpen()),
  ]);

  const report = buildReport({
    date: localDate(nowMs, tz),
    yesterday: {
      events: d.store.eventsBetween(startYesterday, startToday),
      merged: merged && merged.filter((p) => inYesterday(p.mergedAt)),
      closed: closed && closed.filter((i) => inYesterday(i.closedAt)),
    },
    today: {
      openPrs,
      nextItems:
        open &&
        pickNextItems(open, {
          max: 5,
          ...(d.profile.tracker.claimLabel ? { claimLabel: d.profile.tracker.claimLabel } : {}),
          ...(d.profile.tracker.doneLabel ? { doneLabel: d.profile.tracker.doneLabel } : {}),
        }),
    },
    blockers: [],
  });
  return renderReport(report, d.profile.language);
}
