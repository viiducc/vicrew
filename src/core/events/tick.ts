import { collectEvents } from "../../adapters/events/github";
import type { Channel } from "../../adapters/notify/types";
import type { Summarizer } from "../../adapters/summary/claude";
import { GithubPrSource } from "../../adapters/vcs/prs";
import type { Runner } from "../../util/exec";
import { repoKey } from "../access";
import type { Cards } from "../chat/cards";
import { offerActions } from "../chat/offer";
import { eventDailyCap, eventRepos, type Profile } from "../config";
import type { Store } from "../state";
import { readJob } from "../work";
import { cardKey, deliverEvents } from "./deliver";
import { keepEvent } from "./filter";
import { Inbox } from "./inbox";

export type EventsDeps = {
  profile: Profile;
  store: Store;
  runner: Runner;
  /** The chats themselves, without the shared daily cap: events have their own. */
  channels: Channel[];
  cards: Cards;
  summarizer: Summarizer;
  now: () => number;
  log: (m: string) => void;
  settleMs?: number;
};

/**
 * Forgets how far unwatched repos were read, and their unsent events, so that watching them again starts
 * from "now". Run when the daemon starts; a watched repo keeps its place and catches up.
 */
export function forgetUnwatched(store: Store, watched: string[]): void {
  const keep = new Set(watched.map(repoKey));
  const inbox = new Inbox(store);
  const old = inbox.pending().filter((e) => !keep.has(repoKey(e.repo)));
  inbox.markSent(
    old.map((e) => e.key),
    Date.now(),
  );
  const starts = store.db.query("SELECT k FROM kv WHERE k LIKE 'events:start:%'").all() as { k: string }[];
  const drop = store.db.query("DELETE FROM kv WHERE substr(k, 1, length(?1)) = ?1");
  for (const { k } of starts) {
    const repo = k.slice("events:start:".length);
    if (keep.has(repo)) continue;
    store.db.query("DELETE FROM kv WHERE k = ?").run(k);
    drop.run(`events:since:${repo}:`);
    drop.run(cardKey(repo, ""));
  }
}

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
  d.cards.prune();
  await deliverEvents({
    inbox,
    store: d.store,
    channels: d.channels,
    cards: d.cards,
    offer: (events) => offerActions(events, p, readJob(d.store)),
    summarizer: d.summarizer,
    lang: p.language,
    timezone: p.timezone,
    dailyCap: eventDailyCap(p),
    now: d.now,
    log: d.log,
    ...(d.settleMs === undefined ? {} : { settleMs: d.settleMs }),
  });
}
