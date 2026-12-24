import { expect, test } from "bun:test";
import { classifyReview, trustedComments } from "../../src/adapters/review/classify";

const c = (body: string, createdAt: string) => ({ body, createdAt });
const o = { marker: "<!-- review-bot -->" };

test("latest marker comment wins and maps the headline to a verdict", () => {
  const r = classifyReview(
    [
      c("<!-- review-bot -->\n❌ BLOCK MERGE: missing test", "2026-01-02T00:00:00Z"),
      c("hello", "2026-01-03T00:00:00Z"),
    ],
    o,
  );
  expect(r.verdict).toBe("blocked");
  expect(r.headline).toContain("BLOCK MERGE");
});

test("verdicts: pass, needs-human (wins over pass wording), blocked, unknown", () => {
  const v = (t: string) =>
    classifyReview([c(`<!-- review-bot -->\n${t}`, "2026-01-02T00:00:00Z")], o).verdict;
  expect(v("✅ APPROVED")).toBe("pass");
  expect(v("APPROVED — needs a human to merge")).toBe("needs-human");
  expect(v("CHANGES REQUESTED")).toBe("blocked");
  expect(v("¯\\_(ツ)_/¯ no idea")).toBe("unknown");
});

test("no marker comment yet means none; a stale verdict (older than the head commit) is pending", () => {
  expect(classifyReview([c("lgtm from a human", "2026-01-02T00:00:00Z")], o).verdict).toBe("none");
  const stale = classifyReview([c("<!-- review-bot -->\nAPPROVED", "2026-01-02T00:00:00Z")], {
    ...o,
    headCommittedAt: "2026-01-03T00:00:00Z",
  });
  expect(stale.verdict).toBe("pending");
});

test("custom patterns (e.g. another language) override the defaults", () => {
  const r = classifyReview([c("<!-- review-bot -->\nCHẶN MERGE: thiếu test", "2026-01-02T00:00:00Z")], {
    ...o,
    patterns: { blocked: "CHẶN MERGE", pass: "ĐẠT", needsHuman: "CẦN NGƯỜI" },
  });
  expect(r.verdict).toBe("blocked");
});

test("Vietnamese verdict headlines are understood by default", () => {
  const v = (t: string) =>
    classifyReview([{ body: `<!-- review-bot -->\n${t}`, createdAt: "2026-01-02T00:00:00Z" }], {
      marker: "<!-- review-bot -->",
    }).verdict;
  expect(v("ĐẠT")).toBe("pass");
  expect(v("CHẶN MERGE")).toBe("blocked");
  expect(v("ĐẠT — CẦN NGƯỜI MERGE")).toBe("needs-human");
});

test("trustedComments matches logins without case or the [bot] suffix, and drops unknown authors", () => {
  const by = (author?: string) => ({
    body: "BLOCK",
    createdAt: "2026-01-02T00:00:00Z",
    ...(author ? { author } : {}),
  });
  const kept = trustedComments(
    [by("Review-Bot[bot]"), by("review-bot"), by("stranger"), by()],
    ["review-bot"],
  );
  expect(kept.map((x) => x.author)).toEqual(["Review-Bot[bot]", "review-bot"]);
  expect(trustedComments([by("review-bot")], ["review-bot[bot]"])).toHaveLength(1);
  expect(trustedComments([by("x")], [])).toEqual([]);
});

test("the owner's own reply from chat is not a verdict, whatever it says", () => {
  const reply = {
    body: "BLOCK, see below\n\n<!-- vicrew-reply:0123456789ab -->",
    createdAt: "2026-01-02T00:00:00Z",
    author: "crew",
  };
  expect(classifyReview(trustedComments([reply], ["crew"]), {}).verdict).toBe("none");
});

test("classifyReview returns the body the verdict came from", () => {
  const r = classifyReview([c("<!-- review-bot -->\nBLOCK: x", "2026-01-02T00:00:00Z")], o);
  expect(r.body).toBe("<!-- review-bot -->\nBLOCK: x");
});
