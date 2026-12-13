export type ReviewVerdict = "pass" | "blocked" | "needs-human" | "none" | "pending" | "unknown";
export type Comment = { body: string; createdAt: string };
export type Patterns = { pass: string; blocked: string; needsHuman: string };

export const DEFAULT_PATTERNS: Patterns = {
  pass: "APPROVED|LGTM|\\bPASS(ED)?\\b|ĐẠT|✅",
  blocked: "BLOCK|CHẶN|CHANGES REQUESTED|REQUEST(ED)? CHANGES|❌",
  needsHuman: "NEEDS? (A )?HUMAN|HUMAN (TO )?(MERGE|REVIEW)|MANUAL|CẦN NGƯỜI",
};

export function classifyReview(
  comments: Comment[],
  o: { marker?: string; headCommittedAt?: string; patterns?: Partial<Patterns> },
): { verdict: ReviewVerdict; headline?: string; commentedAt?: string } {
  const p = { ...DEFAULT_PATTERNS, ...o.patterns };
  const mine = comments
    .filter((c) => (o.marker ? c.body.includes(o.marker) : true))
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
  const latest = mine[0];
  if (!latest) return { verdict: "none" };
  if (o.headCommittedAt && Date.parse(latest.createdAt) < Date.parse(o.headCommittedAt))
    return { verdict: "pending", commentedAt: latest.createdAt };
  const headline =
    latest.body
      .split("\n")
      .map((l) => l.trim())
      .find((l) => l && l !== o.marker && !l.startsWith("<!--")) ?? "";
  const re = (s: string) => new RegExp(s, "i");
  const verdict: ReviewVerdict = re(p.needsHuman).test(headline)
    ? "needs-human"
    : re(p.blocked).test(headline)
      ? "blocked"
      : re(p.pass).test(headline)
        ? "pass"
        : "unknown";
  return { verdict, headline, commentedAt: latest.createdAt };
}
