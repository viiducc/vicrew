import { FanOut } from "../../adapters/notify/fanout";
import type { Channel } from "../../adapters/notify/types";
import type { Summarizer, Summary } from "../../adapters/summary/claude";
import { repoKey } from "../access";
import type { ActionKind, Cards } from "../chat/cards";
import { renderCard } from "../chat/offer";
import { groupBy, type Lang } from "../format";
import { localDate } from "../schedule";
import type { Store } from "../state";
import { pageUrl, renderEvent, renderEventDigest } from "../templates";
import type { Inbox } from "./inbox";
import type { InboxEvent } from "./types";

const MAX_WAIT_MS = 5 * 60_000; // a busy thread is told by then even if it never settles
const DIGEST_EVERY_MS = 3600_000;
const MAX_CARDS_AT_ONCE = 10;
const RETRY_MS = 120_000; // doubles with each failure of the same card
const MAX_RETRY_MS = 3600_000;
const MAX_CARD_FAILS = 5; // about half an hour; after that the news waits for a digest

/** What is remembered about a card that could not be sent: its summary is not asked for again, its buttons stay. */
type Retry = { keys: string; summary: Summary; cardId: string; fails: number; nextAt: number };
export const cardKey = (repo: string, number: number | "") => `events:card:${repoKey(repo)}#${number}`;

/**
 * Tells the owner about stored events: one card per ticket or PR once it has been quiet for `settleMs`.
 * Past the daily cap, or when too many settled at once, they go into a digest, at most one per hour.
 * A failed card is tried again later, after the others, and ends in a digest if it keeps failing.
 * Events are marked sent once a channel took them; a crash in between may repeat one message.
 */
export async function deliverEvents(d: {
  inbox: Inbox;
  store: Store;
  channels: Channel[];
  cards: Cards;
  /** The actions that fit the events of one ticket or PR. */
  offer: (events: InboxEvent[]) => ActionKind[];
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
  const markSent = (events: InboxEvent[]) =>
    d.inbox.markSent(
      events.map((e) => e.key),
      d.now(),
    );
  /** True once any channel took the card. */
  const sendCard = async (cardId: string): Promise<boolean> => {
    const card = d.cards.get(cardId);
    if (!card) return false;
    const shown = renderCard(card, d.cards.actions(cardId), d.lang);
    const sent = await Promise.all(
      d.channels.map(async (c) => {
        const r = await c.sendCard(shown, { key: cardId });
        if (r.messageRef) d.cards.sentAs(cardId, c.name, r.messageRef);
        if (!r.ok) d.log(`events: card not sent to ${c.name}: ${r.error ?? "unknown error"}`);
        return r.ok;
      }),
    );
    return sent.includes(true);
  };

  let rest = settled;
  if (settled.length <= MAX_CARDS_AT_ONCE) {
    const cards = settled
      .map((events) => {
        const e = events[0] as InboxEvent;
        const kv = cardKey(e.repo, e.number);
        const raw = d.store.getKv(kv);
        return { events, kv, retry: raw ? (JSON.parse(raw) as Retry) : undefined };
      })
      .sort((x, y) => (x.retry?.fails ?? 0) - (y.retry?.fails ?? 0));
    const countKey = `events:count:${localDate(t, d.timezone)}`;
    rest = [];
    for (const { events, kv, retry } of cards) {
      const count = Number(d.store.getKv(countKey) ?? "0");
      const fails = retry?.fails ?? 0;
      if (count >= d.dailyCap || fails >= MAX_CARD_FAILS) {
        rest.push(events);
        continue;
      }
      if (retry && t < retry.nextAt) continue;
      const keys = events.map((e) => e.key).join(" ");
      const texts = events.filter((e) => e.body.trim()).map((e) => ({ author: e.author, body: e.body }));
      const s: Summary =
        retry?.keys === keys
          ? retry.summary
          : texts.length
            ? await d.summarizer.summarize(texts, d.lang)
            : { text: "", todo: [], excerpt: false };
      const e = events[0] as InboxEvent;
      const kinds = d.offer(events);
      const cardId =
        retry?.keys === keys && d.cards.get(retry.cardId)
          ? retry.cardId
          : d.cards.create(
              {
                repo: e.repo,
                number: e.number,
                isPr: !events.some((x) => x.kind === "ticket_opened" || x.kind === "ticket_comment"),
                text: renderEvent({ events, summary: s }, d.lang),
                url: pageUrl(e.url),
                // only buttons need what people wrote
                events: kinds.length ? events.map(({ seenAt: _, ...x }) => x) : [],
              },
              kinds,
            ).card.id;
      if (!(await sendCard(cardId))) {
        const nextAt = t + Math.min(RETRY_MS * 2 ** fails, MAX_RETRY_MS);
        const failed: Retry = { keys, summary: s, cardId, fails: fails + 1, nextAt };
        d.store.setKv(kv, JSON.stringify(failed));
        return; // the chat may be down: do not try the rest now
      }
      markSent(events);
      d.store.setKv(countKey, String(count + 1));
      if (retry) d.store.setKv(kv, "");
    }
  }
  if (rest.length === 0) return;
  if (t - Number(d.store.getKv("events:digest:last") ?? "0") < DIGEST_EVERY_MS) return;
  const digest = await new FanOut(
    d.channels.map((c) => ({ name: c.name, to: c })),
    d.log,
  ).send(renderEventDigest(rest, d.lang));
  if (!digest.ok) return d.log(`events: digest not sent, will try again: ${digest.error}`);
  markSent(rest.flat());
  d.store.setKv("events:digest:last", String(t));
}
