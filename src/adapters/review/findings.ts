import { SEVERITIES, type Severity } from "../scan/parse";
import type { ReviewVerdict } from "./classify";

export type ReviewFinding = { severity: Severity; file?: string; line?: number; message: string };
export type ReviewResult = { summary: string; findings: ReviewFinding[] };
export type Decision = "pass" | "blocked" | "needs-human";

const rank = (s: Severity) => SEVERITIES.indexOf(s);

function extractJson(raw: string): unknown {
  const attempts = [raw.trim(), raw.replace(/```(?:json)?/g, "").trim()];
  const a = raw.indexOf("{");
  const b = raw.lastIndexOf("}");
  if (a >= 0 && b > a) attempts.push(raw.slice(a, b + 1));
  for (const t of attempts) {
    try {
      return JSON.parse(t);
    } catch {
      /* try the next shape */
    }
  }
  throw new Error("review output contained no JSON");
}

export function parseFindings(raw: string): ReviewResult {
  const j = extractJson(raw) as { summary?: unknown; findings?: unknown };
  if (!Array.isArray(j?.findings)) throw new Error("review output has no findings array");
  const findings = (j.findings as Record<string, unknown>[]).map((f) => {
    const sev = String(f.severity ?? "").toLowerCase();
    const severity = (SEVERITIES as readonly string[]).includes(sev) ? (sev as Severity) : "medium"; // unknown means: take it seriously
    return {
      severity,
      message: String(f.message ?? "").slice(0, 500),
      ...(typeof f.file === "string" ? { file: f.file } : {}),
      ...(typeof f.line === "number" ? { line: f.line } : {}),
    };
  });
  return { summary: typeof j.summary === "string" ? j.summary.slice(0, 600) : "", findings };
}

export function decideVerdict(
  findings: ReviewFinding[],
  o: { blockOn: Severity; mergeable?: string; truncated: boolean },
): { verdict: Decision; reason?: string } {
  if (findings.some((f) => rank(f.severity) >= rank(o.blockOn))) return { verdict: "blocked" };
  if (o.truncated)
    return { verdict: "needs-human", reason: "the change could not be fully reviewed automatically" };
  if (o.mergeable === "CONFLICTING") return { verdict: "needs-human", reason: "the MR has merge conflicts" };
  return { verdict: "pass" };
}

const HEADLINE: Record<"vi" | "en", Record<Decision, string>> = {
  vi: { pass: "✅ ĐẠT", blocked: "⛔ CHẶN MERGE", "needs-human": "🙋 CẦN NGƯỜI XỬ LÝ" },
  en: { pass: "✅ APPROVED", blocked: "⛔ BLOCK MERGE", "needs-human": "🙋 NEEDS A HUMAN" },
};

export const headlineFor = (v: Decision, lang: "vi" | "en") => HEADLINE[lang][v];

export function renderReviewComment(o: {
  verdict: Decision;
  summary: string;
  findings: ReviewFinding[];
  marker: string;
  lang: "vi" | "en";
  reason?: string;
}): string {
  const sorted = [...o.findings].sort((a, b) => rank(b.severity) - rank(a.severity));
  const lines = sorted
    .slice(0, 20)
    .map((f) => `- [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ""} ` : ""}${f.message}`);
  return [
    o.marker,
    headlineFor(o.verdict, o.lang),
    ...(o.reason ? ["", o.reason] : []),
    ...(o.summary ? ["", o.summary] : []),
    ...(lines.length ? ["", ...lines, ...(sorted.length > 20 ? [`…+${sorted.length - 20}`] : [])] : []),
    "",
    o.lang === "vi" ? "_Review tự động bởi vicrew._" : "_Automated review by vicrew._",
  ].join("\n");
}

export type { ReviewVerdict };
