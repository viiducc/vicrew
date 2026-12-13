import { expect, test } from "bun:test";
import type { Item } from "../../src/adapters/tracker/types";
import { buildReport, pickNextItems, renderReport } from "../../src/core/report";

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
