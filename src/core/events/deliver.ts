import type { Notifier } from "../../adapters/notify/types";
import type { Summarizer } from "../../adapters/summary/claude";
import { repoKey } from "../access";
import { groupBy, type Lang } from "../format";
import { localDate } from "../schedule";
import type { Store } from "../state";
import { renderEvent, renderEventDigest } from "../templates";
import type { Inbox } from "./inbox";
import type { InboxEvent } from "./types";

const MAX_WAIT_MS = 5 * 60_000; // a busy thread is told by then even if it never settles
const DIGEST_EVERY_MS = 3600_000;
const MAX_CARDS_AT_ONCE = 10;

/**
 * Tells the owner about stored events: one card per ticket or PR once it has been quiet for `settleMs`.
 * Past the daily cap, or when too many settled at once, they go into a digest, at most one per hour.
 * Events are marked sent only after the channel took them; a crash in between may repeat one message.
 */
export async function deliverEvents(d: {
  inbox: Inbox;
  store: Store;
  channel: Notifier;
  summarizer: Summarizer;
  lang: Lang;
  timezone: string;
  dailyCap: number;
  now: () => number;
  log: (m: string) => void;
  settleMs?: number;
}): Promise<void> {
  const settleMs = d.settleMs ?? 60_000;
  const t = d.now();
  const settled = groupBy(d.inbox.pending(), (e) => `${repoKey(e.repo)}#${e.number}`)
    .map(([, events]) => events)
    .filter((events) => {
      const seen = events.map((e) => e.seenAt);
      return t - Math.max(...seen) >= settleMs || t - Math.min(...seen) >= MAX_WAIT_MS;
    });
  const send = async (text: string, events: InboxEvent[]): Promise<boolean> => {
    const r = await d.channel.send(text);
    if (r.ok)
      d.inbox.markSent(
        events.map((e) => e.key),
        d.now(),
      );
    else d.log(`events: message not sent, will try again: ${r.error ?? "unknown error"}`);
    return r.ok;
  };

  let rest = settled;
  if (settled.length <= MAX_CARDS_AT_ONCE) {
    const countKey = `events:count:${localDate(t, d.timezone)}`;
    while (rest.length > 0) {
      const count = Number(d.store.getKv(countKey) ?? "0");
      if (count >= d.dailyCap) break;
      const events = rest[0] as InboxEvent[];
      const texts = events.filter((e) => e.body.trim()).map((e) => ({ author: e.author, body: e.body }));
      const s = texts.length ? await d.summarizer.summarize(texts, d.lang) : { text: "", excerpt: false };
      if (!(await send(renderEvent({ events, summary: s.text, excerpt: s.excerpt }, d.lang), events))) return;
      d.store.setKv(countKey, String(count + 1));
      rest = rest.slice(1);
    }
  }
  if (rest.length === 0) return;
  if (t - Number(d.store.getKv("events:digest:last") ?? "0") < DIGEST_EVERY_MS) return;
  if (await send(renderEventDigest(rest, d.lang), rest.flat()))
    d.store.setKv("events:digest:last", String(t));
}
