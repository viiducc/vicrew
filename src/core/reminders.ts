import type { Notifier } from "../adapters/notify/types";
import { type OpenPr, readOpenPrs, readUrgent } from "../adapters/reminders/github";
import type { Runner } from "../util/exec";
import { repoKey } from "./access";
import type { Profile } from "./config";
import { localDate, localMinutes } from "./schedule";
import type { Store } from "./state";
import { renderFailingChecks, renderStuck } from "./templates";

export type RemindersDeps = {
  profile: Profile;
  store: Store;
  runner: Runner;
  notifier: Notifier;
  now: () => number;
  log: (m: string) => void;
};

const HOUR = 3600_000;
const MAX_FAILING = 8;
const TOLD = "remind:told";
const DAY_DONE = "remind:day";
/** Checks do not fall on the same minute each day, so "three days ago" may be a little less. */
const SLACK = 12 * HOUR;

/**
 * One look at GitHub, without a model: failing checks are told at once, stuck PRs and urgent tickets
 * nobody has in one message a day. Each only when it is new or still true after `againDays`.
 */
export async function runReminders(d: RemindersDeps): Promise<void> {
  const p = d.profile;
  const o = p.reminders;
  const t = d.now();
  const unread: string[] = [];
  const read = async <T>(source: string, f: () => Promise<T[]>): Promise<T[]> => {
    try {
      return await f();
    } catch (e) {
      unread.push(source);
      d.log(`reminders: ${source} not read: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    }
  };
  const repos = o.repos ?? p.vcs.repos;
  const prs: OpenPr[] = [];
  for (const r of repos)
    prs.push(...(await read(`prs ${repoKey(r)}`, () => readOpenPrs(d.runner, r))).filter((x) => !x.isDraft));
  const taken = {
    ...(p.tracker.claimLabel ? { claimLabel: p.tracker.claimLabel } : {}),
    ...(p.tracker.doneLabel ? { doneLabel: p.tracker.doneLabel } : {}),
    gaveUp: JSON.parse(d.store.getKv("work:skip") || "[]") as string[],
  };
  const tickets = await read("tickets", () => readUrgent(d.runner, p.tracker.repo, o.urgentLabel, taken));

  // a key starts with its source, so an unreadable source keeps what was told about it
  const source = (x: OpenPr) => `prs ${repoKey(x.repo)}`;
  const failing = prs
    .filter((x) => x.failing.length)
    .map((x) => ({ key: `${source(x)} checks ${x.number} ${x.head}`, x }));
  const idle = prs
    .filter((x) => t - Date.parse(x.updatedAt) >= o.prIdleHours * HOUR)
    .map((x) => ({ key: `${source(x)} idle ${x.number}`, x }));
  const urgent = tickets
    .filter((x) => t - Date.parse(x.createdAt) >= o.urgentHours * HOUR)
    .map((x) => ({ key: `tickets ${x.number}`, x }));

  const before = JSON.parse(d.store.getKv(TOLD) || "{}") as Record<string, number>;
  const holds = new Set([...failing, ...idle, ...urgent].map((i) => i.key));
  const told = Object.fromEntries(
    Object.entries(before).filter(([k]) => holds.has(k) || unread.some((s) => k.startsWith(`${s} `))),
  );
  const save = () => d.store.setKv(TOLD, JSON.stringify(told));
  const send = async (text: string, keys: string[]): Promise<boolean> => {
    const r = await d.notifier.send(text);
    if (!r.ok) {
      d.log(`reminders: not sent, will try again: ${r.error ?? "unknown error"}`);
      return false;
    }
    for (const k of keys) told[k] = t;
    save();
    return true;
  };
  save();

  // the ones that do not fit are told at the next check
  const broken = failing.filter((i) => told[i.key] === undefined).slice(0, MAX_FAILING);
  if (broken.length)
    await send(
      renderFailingChecks(
        broken.map((i) => i.x),
        p.language,
      ),
      broken.map((i) => i.key),
    );

  // the day whose set time came last: a time missed at night or during sleep is made up for
  const [h = 0, m = 0] = o.time.split(":").map(Number);
  const passed = localMinutes(t, p.timezone) >= h * 60 + m;
  const day = localDate(passed ? t : t - 24 * HOUR, p.timezone);
  const done = d.store.getKv(DAY_DONE);
  if (done === undefined && !passed) d.store.setKv(DAY_DONE, day); // just turned on: wait for the set time
  if (done === undefined ? !passed : done >= day) return;
  const due = (i: { key: string }) => t - (told[i.key] ?? 0) >= o.againDays * 24 * HOUR - SLACK;
  const prsDue = idle.filter(due);
  const ticketsDue = urgent.filter(due);
  const any = prsDue.length + ticketsDue.length > 0;
  if (!any && unread.length) return; // nothing seen is not the same as nothing there
  if (any) {
    const shown = renderStuck(
      { prs: prsDue.map((i) => i.x), tickets: ticketsDue.map((i) => i.x), repo: p.tracker.repo, now: t },
      p.language,
    );
    if (
      !(await send(
        shown.text,
        // the ones that did not fit are named the next day
        [
          ...prsDue.filter((i) => shown.prs.includes(i.x)),
          ...ticketsDue.filter((i) => shown.tickets.includes(i.x)),
        ].map((i) => i.key),
      ))
    )
      return;
  }
  d.store.setKv(DAY_DONE, day);
}
