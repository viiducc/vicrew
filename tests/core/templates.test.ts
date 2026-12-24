import { expect, test } from "bun:test";
import type { Summary } from "../../src/adapters/summary/claude";
import type { InboxEvent } from "../../src/core/events/types";
import { capList, shortRepo, truncate } from "../../src/core/format";
import { parseStyled, plain } from "../../src/core/style";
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

const sum = (text: string, todo: string[] = [], excerpt = false): Summary => ({ text, todo, excerpt });
const card = (events: InboxEvent[], s: Summary, lang: "vi" | "en" = "vi") =>
  plain(renderEvent({ events, summary: s }, lang));

test("event card: exact text of a comment, with its title in bold and what to do as a list", () => {
  const e = event({ title: "[Dealer][Bug] Tổng tiền sai khi có giảm giá" });
  const s = sum("Trang thanh toán trừ giảm giá hai lần.", ["Sửa trước khi merge", "Thêm test"]);
  expect(card([e], s)).toBe(
    [
      "💬 Tổng tiền sai khi có giảm giá",
      "Lan bình luận · shop-web #42",
      "",
      "Trang thanh toán trừ giảm giá hai lần.",
      "",
      "👉 Cần làm:",
      "• Sửa trước khi merge",
      "• Thêm test",
      "",
      "https://github.com/acme/shop-web/pull/42",
    ].join("\n"),
  );
  const { text, runs } = parseStyled(renderEvent({ events: [e], summary: s }, "vi"));
  expect(runs.map((r) => [r.style, text.slice(r.start, r.start + r.len)])).toEqual([
    ["bold", "Tổng tiền sai khi có giảm giá"],
    ["bold", "Cần làm:"],
  ]);
  expect(card([e], sum("Bắt đầu", [], true))).toContain("\n\nTrích: Bắt đầu\n\n");
  expect(card([e], sum("Start", [], true), "en")).toContain("\n\nExcerpt: Start\n\n");
});

test("event card: icon and second line say what happened, in both languages", () => {
  const three = [event(), event(), event({ author: "Minh" })];
  const rows: [InboxEvent[], string, string, string][] = [
    [[event()], "💬", "Lan bình luận", "Lan commented"],
    [[event({ kind: "ticket_opened" })], "🆕", "Lan mở ticket", "Lan opened a ticket"],
    [[review("approved")], "✅", "Lan đã duyệt", "Lan approved"],
    [[review("changes_requested")], "⛔", "Lan yêu cầu sửa", "Lan requested changes"],
    [[review("commented")], "💬", "Lan bình luận", "Lan commented"],
    [three, "💬", "Lan, Minh · 3 bình luận", "Lan, Minh · 3 comments"],
    [
      [review("changes_requested"), review("approved", { author: "Minh" }), event()],
      "⛔",
      "Lan, Minh · 3 cập nhật · yêu cầu sửa",
      "Lan, Minh · 3 updates · requested changes",
    ],
  ];
  for (const [events, icon, vi, en] of rows) {
    const [head, second] = card(events, sum("s")).split("\n");
    expect(head).toBe(`${icon} Discount on checkout`);
    expect(second).toBe(`${vi} · shop-web #42`);
    expect(card(events, sum("s"), "en").split("\n")[1]).toBe(`${en} · shop-web #42`);
  }
  const { runs } = parseStyled(renderEvent({ events: [review("approved")], summary: sum("") }, "vi"));
  expect(runs[1]?.style).toBe("good");
});

test("event card: no links from the title, no empty blocks, and a fallback when the title is unknown", () => {
  const t = ticket({ title: "[BE] Total [wrong](https://evil.example)\nx" });
  expect(card([t], sum(""), "en").split("\n")).toEqual([
    "🆕 Total wrong x",
    "Lan opened a ticket · shop-tickets #51",
    "",
    "https://github.com/acme/shop-web/pull/42",
  ]);
  expect(card([event({ title: "" })], sum("s"), "en")).toStartWith("💬 shop-web #42\nLan commented\n\ns");
  expect(card([event({ title: "[Bug]" })], sum("s"), "en")).toStartWith("💬 [Bug]\n");
});

test("event digest: title, who and link for each, at most 8, and the rest as a number", () => {
  const groups = Array.from({ length: 12 }, (_, i) => [event({ number: i + 1 })]);
  groups[0] = [event({ number: 1 }), event({ number: 1 }), review("approved", { number: 1, author: "Minh" })];
  const vi = plain(renderEventDigest(groups, "vi")).split("\n\n");
  expect(vi[0]).toBe("🗂️ 14 cập nhật mới");
  expect(vi[1]).toBe(
    "#1 Discount on checkout\nshop-web · Lan, Minh · 3 cập nhật\nhttps://github.com/acme/shop-web/pull/42",
  );
  expect(vi[2]).toContain("\nshop-web · Lan · 1 bình luận\n");
  expect(vi).toHaveLength(10);
  expect(vi.at(-1)).toBe("…và 4 mục nữa");
  expect(plain(renderEventDigest(groups, "en"))).toStartWith("🗂️ 14 new updates\n\n");
  const long = groups.map((g) => g.map((e) => ({ ...e, title: "x".repeat(500) })));
  expect(renderEventDigest(long, "vi").length).toBeLessThan(2000);
});

test("no message leaves a style open or lets one span lines", () => {
  for (const lang of ["vi", "en"] as const)
    for (const n of TEMPLATE_NAMES)
      for (const line of SAMPLES[n](lang).split("\n")) {
        const marks = [...line].filter((c) => c < "\u0006").length;
        expect([n, marks % 2]).toEqual([n, 0]);
      }
});
