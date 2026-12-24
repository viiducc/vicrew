import { dropHidden } from "../format";
import type { InboxEvent } from "./types";

/** What people wrote, newest first and without hidden parts, with the code line each comment is about. */
export function describeEvents(events: InboxEvent[], max: number): string {
  const clean = (s: string | undefined) => dropHidden(s ?? "").trim();
  return [...events]
    .reverse()
    .filter((e) => clean(e.body))
    .map((e) => {
      const at = e.path ? `, on ${clean(e.path)}${e.line ? ` line ${e.line}` : ""}` : "";
      const code = clean(e.hunk);
      return `${e.author}${at}:\n${clean(e.body)}${code ? `\nThe code there:\n${code}` : ""}`;
    })
    .join("\n\n")
    .slice(0, max);
}
