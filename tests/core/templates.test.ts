import { expect, test } from "bun:test";
import type { InboxEvent } from "../../src/core/events/types";
import { capList, shortRepo, truncate } from "../../src/core/format";
import {
  renderBuildStatus,
  renderEvent,
  renderEventDigest,
  renderMrOpened,
  renderReviewResult,
  renderTicketUpdate,
  SAMPLES,
  TEMPLATE_NAMES,
} from "../../src/core/templates";

test("format helpers: shortRepo drops the owner, truncate adds an ellipsis, capList reports the rest", () => {
  expect(shortRepo("acme/shop-web")).toBe("shop-web");
  expect(truncate("a".repeat(100), 10)).toBe(`${"a".repeat(9)}…`);
  expect(truncate("short", 10)).toBe("short");
  expect(capList([1, 2, 3, 4, 5], 3)).toEqual({ shown: [1, 2, 3], more: 2 });
  expect(capList([1], 3)).toEqual({ shown: [1], more: 0 });
});

test("every template renders in both languages within Zalo's 2000 character limit", () => {
  expect(TEMPLATE_NAMES.length).toBeGreaterThanOrEqual(8);
  for (const lang of ["vi", "en"] as const)
    for (const n of TEMPLATE_NAMES) {
      const t = SAMPLES[n](lang);
      expect(t.length).toBeGreaterThan(20);
      expect(t.length).toBeLessThanOrEqual(2000);
      expect(t).not.toContain("undefined");
    }
});

test("MR opened shows repo, number, title, link and the scan result", () => {
  const t = renderMrOpened(
    {
      repo: "acme/shop-web",
      number: 7,
      title: "fix: cart total",
      url: "https://x/7",
      ticket: "#44",
      scan: "pass",
    },
    "en",
  );
  for (const s of ["shop-web", "#7", "fix: cart total", "https://x/7", "#44"]) expect(t).toContain(s);
  expect(t.toLowerCase()).toContain("scan");
});

test("review result differs per verdict and always carries the link", () => {
  const base = { repo: "acme/a", number: 1, title: "t", url: "https://x/1", round: 2 };
  const out = (["pass", "blocked", "needs-human"] as const).map((verdict) =>
    renderReviewResult({ ...base, verdict, summary: "why" }, "vi"),
  );
  expect(new Set(out).size).toBe(3);
  for (const o of out) expect(o).toContain("https://x/1");
  expect(out[1]).toContain("why");
});

test("build status and ticket update cover each state", () => {
  const states = ["success", "failed", "running"] as const;
  expect(
    new Set(states.map((status) => renderBuildStatus({ app: "App", branch: "develop", status }, "en"))).size,
  ).toBe(3);
  const ts = (["started", "done", "blocked"] as const).map((state) =>
    renderTicketUpdate({ id: "#9", title: "x", state, note: "n" }, "en"),
  );
  expect(new Set(ts).size).toBe(3);
});

test("MR opened shows the QA result when verification ran", () => {
  const t = renderMrOpened(
    { repo: "o/a", number: 1, title: "t", url: "u", scan: "pass", verify: "pass" },
    "en",
  );
  expect(t).toContain("QA: passed");
  expect(
    renderMrOpened({ repo: "o/a", number: 1, title: "t", url: "u", scan: "pass", verify: "off" }, "en"),
  ).not.toContain("QA:");
});

const event = (over: Partial<InboxEvent> = {}): InboxEvent => ({
  key: "comment:1",
  kind: "pr_comment",
  repo: "acme/shop-web",
  number: 42,
  title: "Discount on checkout",
  url: "https://github.com/acme/shop-web/pull/42#issuecomment-1",
  author: "Lan",
  authorIsBot: false,
  body: "b",
  createdAt: "2026-01-01T00:00:00Z",
  ...over,
});
const review = (reviewState: InboxEvent["reviewState"], over: Partial<InboxEvent> = {}) =>
  event({ kind: "review_submitted", reviewState, ...over });
const ticket = (over: Partial<InboxEvent> = {}) =>
  event({ kind: "ticket_opened", repo: "acme/shop-tickets", number: 51, title: "Total is wrong", ...over });

test("event card: exact text of a comment", () => {
  const summary = "Tổng tiền sai khi có giảm giá, cần sửa trước khi merge.";
  expect(renderEvent({ events: [event()], summary, excerpt: false }, "vi")).toBe(
    "💬 shop-web#42 · Lan bình luận\nTổng tiền sai khi có giảm giá, cần sửa trước khi merge.\nhttps://github.com/acme/shop-web/pull/42#issuecomment-1",
  );
  expect(renderEvent({ events: [event()], summary: "Start of it", excerpt: true }, "vi")).toContain(
    "\nTrích: Start of it\n",
  );
  expect(renderEvent({ events: [event()], summary: "Start of it", excerpt: true }, "en")).toContain(
    "\nExcerpt: Start of it\n",
  );
});

test("event card: the first line says what happened, in both languages", () => {
  const three = [event(), event(), event({ author: "Minh" })];
  const rows: [InboxEvent[], string, string][] = [
    [[event()], "💬 shop-web#42 · Lan bình luận", "💬 shop-web#42 · Lan commented"],
    [[ticket()], "🆕 shop-tickets#51 · Lan mở ticket", "🆕 shop-tickets#51 · Lan opened a ticket"],
    [[review("approved")], "✅ shop-web#42 · Lan đã duyệt", "✅ shop-web#42 · Lan approved"],
    [
      [review("changes_requested")],
      "⛔ shop-web#42 · Lan yêu cầu sửa",
      "⛔ shop-web#42 · Lan requested changes",
    ],
    [[review("commented")], "💬 shop-web#42 · Lan bình luận", "💬 shop-web#42 · Lan commented"],
    [three, "💬 shop-web#42 · Lan, Minh: 3 cập nhật", "💬 shop-web#42 · Lan, Minh: 3 updates"],
    [
      [review("changes_requested"), review("approved", { author: "Minh" }), event()],
      "⛔ shop-web#42 · Lan, Minh: 3 cập nhật",
      "⛔ shop-web#42 · Lan, Minh: 3 updates",
    ],
  ];
  for (const [events, vi, en] of rows) {
    const g = { events, summary: "s", excerpt: false };
    expect(renderEvent(g, "vi").split("\n")[0]).toBe(vi);
    expect(renderEvent(g, "en").split("\n")[0]).toBe(en);
  }
});

test("event card: a ticket shows its title, an empty approval has no summary line, the link is the newest", () => {
  const url = "https://github.com/acme/shop-tickets/issues/51";
  const t = ticket({ title: "Total [wrong](https://evil.example)\nx", url });
  expect(
    renderEvent({ events: [t], summary: "", excerpt: false }, "en")
      .split("\n")
      .slice(1),
  ).toEqual(["Total wrong x", url]);
  expect(
    renderEvent({ events: [t], summary: "Why", excerpt: false }, "en")
      .split("\n")
      .slice(1),
  ).toEqual(["Total wrong x", "Why", url]);
  expect(
    renderEvent({ events: [review("approved")], summary: "", excerpt: false }, "en").split("\n"),
  ).toHaveLength(2);
  const newer = event({ createdAt: "2026-01-02T00:00:00Z", url: "https://x/newer" });
  expect(renderEvent({ events: [newer, event()], summary: "s", excerpt: false }, "en")).toEndWith(
    "\nhttps://x/newer",
  );
});

test("event digest: counts, at most 10 lines, and the rest as a number", () => {
  const groups = Array.from({ length: 12 }, (_, i) => [event({ number: i + 1 })]);
  groups[0] = [event({ number: 1 }), event({ number: 1 }), event({ number: 1 })];
  const vi = renderEventDigest(groups, "vi").split("\n");
  expect(vi[0]).toBe("🗂️ 14 cập nhật ở 12 nơi");
  expect(vi[1]).toBe("• shop-web#1 (3) Discount on checkout");
  expect(vi).toHaveLength(12);
  expect(vi.at(-1)).toBe("…và 2 mục nữa");
  expect(renderEventDigest(groups, "en").split("\n")[0]).toBe("🗂️ 14 updates in 12 places");
  const long = groups.map((g) => g.map((e) => ({ ...e, title: "x".repeat(500) })));
  expect(renderEventDigest(long, "vi").length).toBeLessThan(2000);
});
