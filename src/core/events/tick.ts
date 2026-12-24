import { collectEvents } from "../../adapters/events/github";
import type { Notifier } from "../../adapters/notify/types";
import type { Summarizer } from "../../adapters/summary/claude";
import { GithubPrSource } from "../../adapters/vcs/prs";
import type { Runner } from "../../util/exec";
import { eventRepos, type Profile } from "../config";
import type { Store } from "../state";
import { deliverEvents } from "./deliver";
import { keepEvent } from "./filter";
import { Inbox } from "./inbox";

export type EventsDeps = {
  profile: Profile;
  store: Store;
  runner: Runner;
  /** The chat itself, without the shared daily cap: events have their own. */
  channel: Notifier;
  summarizer: Summarizer;
  now: () => number;
  log: (m: string) => void;
  settleMs?: number;
};

/** One pass: read what is new on GitHub, store what the owner cares about, tell them. Never writes to GitHub. */
export async function runEventsTick(d: EventsDeps): Promise<void> {
  const p = d.profile;
  const inbox = new Inbox(d.store);
  try {
    // first, because without the login vicrew's own comments could not be told apart
    const self = await new GithubPrSource(d.runner).viewer();
    const { events, commit } = await collectEvents({
      runner: d.runner,
      store: d.store,
      repos: eventRepos(p),
      now: d.now,
      log: d.log,
    });
    const marker = p.work.review.marker;
    const filter = {
      self,
      markers: ["<!-- vicrew", p.reviewer.marker],
      ...(marker ? { reviewMarker: marker } : {}),
      trusted: p.work.review.authors,
      ignoreAuthors: p.events.ignoreAuthors,
    };
    for (const e of events) if (keepEvent(e, filter)) inbox.add(e, d.now());
    commit();
  } catch (e) {
    d.log(`events: nothing collected this time: ${e instanceof Error ? e.message : String(e)}`);
  }
  await deliverEvents({
    inbox,
    store: d.store,
    channel: d.channel,
    summarizer: d.summarizer,
    lang: p.language,
    timezone: p.timezone,
    dailyCap: p.events.dailyCap,
    now: d.now,
    log: d.log,
    ...(d.settleMs === undefined ? {} : { settleMs: d.settleMs }),
  });
}
