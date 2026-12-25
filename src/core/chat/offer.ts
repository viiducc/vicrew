import type { Card } from "../../adapters/notify/types";
import { loginKey } from "../../adapters/review/classify";
import { atLeast, levelOf, repoKey, resolveAccess } from "../access";
import { type Profile, verdictMarker } from "../config";
import type { InboxEvent } from "../events/types";
import { dropHidden, type Lang } from "../format";
import type { Job } from "../work";
import type { ActionKind, StoredAction, StoredCard } from "./cards";

export const LABELS: Record<ActionKind, Record<Lang, string>> = {
  take: { vi: "Nhận việc", en: "Take it" },
  fix: { vi: "Sửa", en: "Fix" },
  reply: { vi: "Trả lời", en: "Reply" },
  ignore: { vi: "Bỏ qua", en: "Ignore" },
  post: { vi: "Đăng lên GitHub", en: "Post to GitHub" },
  ask: { vi: "Hỏi bot", en: "Ask the bot" },
  learn: { vi: "Lưu bài học", en: "Save lesson" },
};

const WORDS: Partial<Record<ActionKind, { words: "needed" | "optional" }>> = {
  reply: { words: "needed" },
  learn: { words: "optional" },
};

/** Whether the crew may still fix this PR: its job waits for review and has rounds left. */
export function canFix(p: Profile, job: Job | undefined, repo: string, number: number): boolean {
  return (
    p.work.enabled &&
    job?.phase === "awaiting-review" &&
    job.prNumber === number &&
    repoKey(job.repo) === repoKey(repo) &&
    job.fixRounds < p.work.maxFixRounds
  );
}

/** A trusted reviewer's verdict: the work loop acts on it without being asked. */
function isVerdict(e: InboxEvent, p: Profile): boolean {
  const marker = verdictMarker(p);
  return (
    e.kind === "pr_comment" && // the loop reads no reviews and no inline comments
    p.work.review.authors.some((a) => loginKey(a) === loginKey(e.author)) &&
    (marker === undefined || e.body.includes(marker))
  );
}

/** The actions that fit the events of one ticket or PR. Checked again when one runs. */
export function offerActions(events: InboxEvent[], p: Profile, job: Job | undefined): ActionKind[] {
  const e = events[0];
  if (!p.chat.enabled || !e) return [];
  if (!atLeast(levelOf(resolveAccess(p), e.repo), "comment")) return ["ignore"];
  const newTicket =
    repoKey(e.repo) === repoKey(p.tracker.repo) && events.some((x) => x.kind === "ticket_opened");
  const toFix = events.some((x) => dropHidden(x.body).trim() && !isVerdict(x, p));
  return [
    ...(newTicket && p.work.enabled ? (["take"] as const) : []),
    ...(canFix(p, job, e.repo, e.number) && toFix ? (["fix"] as const) : []),
    "reply",
    "ignore",
  ];
}

/** A card as it stands now: what is still open as buttons, what came of the rest as text. */
export function renderCard(card: StoredCard, actions: StoredAction[], lang: Lang): Card {
  const foot = [card.foot, ...actions.map((a) => a.result)].filter(Boolean).join("\n\n");
  const picks = actions.some((a) => a.state === "open" && a.kind !== "ignore");
  return {
    text: card.text,
    ...(foot ? { foot } : {}),
    ...(card.url ? { url: card.url } : {}),
    ...(card.code && picks ? { code: card.code } : {}),
    buttons: actions
      .map((a, i) => ({ id: a.id, label: LABELS[a.kind][lang], n: i + 1, state: a.state, ...WORDS[a.kind] }))
      .filter((b) => b.state === "open")
      .map(({ state: _, ...b }) => b),
  };
}
