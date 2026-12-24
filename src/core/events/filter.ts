import { loginKey } from "../../adapters/review/classify";
import type { InboxEvent } from "./types";

export type FilterOpts = {
  /** vicrew's own GitHub login. */
  self: string;
  /** Hidden markers of comments vicrew writes. */
  markers: string[];
  /** Marker of an outside review bot whose verdicts the owner wants to see. */
  reviewMarker?: string;
  /** Bots that are always kept. */
  trusted: string[];
  ignoreAuthors: string[];
};

/** Whether the owner should hear about an event. */
export function keepEvent(e: InboxEvent, o: FilterOpts): boolean {
  const who = loginKey(e.author);
  const among = (xs: string[]) => xs.some((x) => loginKey(x) === who);
  if (among(o.ignoreAuthors)) return false;
  const ticket = e.kind === "ticket_opened";
  const own = who === loginKey(o.self);
  if (ticket && own) return true; // the owner often shares this account and files tickets with it
  if (own) return false;
  if (!ticket && o.markers.some((m) => e.body.includes(m))) return false;
  if (e.authorIsBot && !among(o.trusted) && !(o.reviewMarker && e.body.includes(o.reviewMarker)))
    return false;
  if (ticket || e.body.trim()) return true;
  return e.kind === "review_submitted" && e.reviewState !== "commented";
}
