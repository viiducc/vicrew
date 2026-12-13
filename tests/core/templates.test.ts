import { expect, test } from "bun:test";
import { capList, shortRepo, truncate } from "../../src/core/format";
import {
  renderBuildStatus,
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
