import { expect, test } from "bun:test";
import type { Item } from "../../src/adapters/tracker/types";
import { buildReport, pickNextItems, renderReport } from "../../src/core/report";
import { plain } from "../../src/core/style";

const item = (id: string, labels: string[], updatedAt: string): Item => ({
  id,
  title: `t-${id}`,
  url: `u-${id}`,
  labels,
  updatedAt,
});

test("pickNextItems skips claimed/done and orders P1,P2,P3,none then oldest", () => {
  const open = [
    item("a", ["P3"], "2026-01-01"),
    item("b", [], "2026-01-01"),
    item("c", ["P1"], "2026-03-01"),
    item("d", ["P1"], "2026-02-01"),
    item("e", ["P2", "claimed"], "2026-01-01"),
    item("f", ["done"], "2026-01-01"),
    item("g", ["P2"], "2026-01-01"),
  ];
  const got = pickNextItems(open, { claimLabel: "claimed", doneLabel: "done", max: 10 }).map((i) => i.id);
  expect(got).toEqual(["d", "c", "g", "a", "b"]);
  expect(pickNextItems(open, { claimLabel: "claimed", doneLabel: "done", max: 2 })).toHaveLength(2);
});

const base = {
  date: "2026-12-13",
  yesterday: { events: [], merged: [], closed: [] },
  today: { openPrs: [], nextItems: [] },
  blockers: [] as string[],
};

test("render vi has Vietnamese headings, en has English", () => {
  const r = buildReport(base);
  const vi = renderReport(r, "vi");
  expect(vi).toContain("Hôm qua");
  expect(vi).toContain("Hôm nay");
  expect(vi).toContain("Vướng mắc");
  const en = renderReport(r, "en");
  expect(en).toContain("Yesterday");
  expect(en).toContain("Today");
  expect(en).toContain("Blockers");
});

test("empty yesterday renders an explicit no-activity line", () => {
  expect(renderReport(buildReport(base), "vi")).toContain("Không có hoạt động");
});

test("null source renders unavailable marker and still renders other sections", () => {
  const r = buildReport({
    ...base,
    yesterday: { events: [], merged: null, closed: [item("x", [], "z")] },
    today: { openPrs: null, nextItems: null },
  });
  const vi = renderReport(r, "vi");
  expect(vi).toContain("(không lấy được dữ liệu: PR đã merge)");
  expect(vi).toContain("(không lấy được dữ liệu: PR đang mở)");
  expect(vi).toContain("t-x");
});

test("blockers empty renders 'Không có'; non-empty lists them", () => {
  expect(renderReport(buildReport(base), "vi")).toMatch(/Vướng mắc[\s\S]*Không có/);
  const vi = renderReport(buildReport({ ...base, blockers: ["API chậm"] }), "vi");
  expect(vi).toContain("API chậm");
});

test("daily report: summary line, owner stripped, grouped by repo, capped with a remainder", () => {
  const pr = (n: number, repo = "acme/shop-web") => ({
    repo,
    number: n,
    title: `title ${n}`,
    url: `u${n}`,
    state: "merged" as const,
    isDraft: false,
  });
  const many = Array.from({ length: 12 }, (_, i) => pr(i + 1));
  const text = renderReport(
    buildReport({
      ...base,
      yesterday: { events: [], merged: [...many, pr(99, "acme/shop-api")], closed: [] },
      today: { openPrs: [], nextItems: [] },
    }),
    "en",
  );
  expect(text).not.toContain("acme/");
  expect(text).toContain("shop-web (12)");
  expect(text).toContain("shop-api (1)");
  expect(text).toContain("#1 title 1");
  expect(text).toContain("and 4 more");
  expect(text.split("\n")[1]).toMatch(/13 PRs merged/);
});

test("daily report: a blank line between the lists of one section", () => {
  const text = renderReport(
    buildReport({
      ...base,
      yesterday: {
        events: [],
        merged: [{ repo: "o/r", number: 1, title: "a", url: "u", state: "merged", isDraft: false }],
        closed: [item("o/t#2", [], "z")],
      },
    }),
    "en",
  );
  expect(plain(text)).toContain(
    "✅ Yesterday\nMerged PRs (1)\n r (1)\n   • #1 a\n\nClosed issues (1)\n • #2 t-o/t#2\n",
  );
});

test("daily report: long titles are truncated and vi date reads dd/mm/yyyy", () => {
  const long = "x".repeat(200);
  const text = renderReport(
    buildReport({
      ...base,
      yesterday: {
        events: [],
        merged: [{ repo: "o/r", number: 1, title: long, url: "u", state: "merged", isDraft: false }],
        closed: [],
      },
    }),
    "vi",
  );
  expect(text).toContain("13/12/2026");
  expect(text).not.toContain(long);
  expect(text).toContain("…");
});
