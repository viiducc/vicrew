import type { Item } from "../adapters/tracker/types";
import type { Pr } from "../adapters/vcs/types";
import { bullet, capList, formatDate, groupBy, type Lang, shortId, shortRepo, truncate } from "./format";
import type { Event } from "./state";
import { bold } from "./style";

export type ReportInput = {
  date: string;
  yesterday: { events: Event[]; merged: Pr[] | null; closed: Item[] | null };
  today: { openPrs: Pr[] | null; nextItems: Item[] | null };
  blockers: string[];
};
export type Report = ReportInput;

export function buildReport(input: ReportInput): Report {
  return input;
}

const prio = (labels: string[]): number => {
  const i = ["P1", "P2", "P3"].findIndex((p) => labels.includes(p));
  return i === -1 ? 3 : i;
};

export function pickNextItems(
  open: Item[],
  o: { claimLabel?: string; doneLabel?: string; max: number },
): Item[] {
  return open
    .filter(
      (i) =>
        !(o.claimLabel && i.labels.includes(o.claimLabel)) &&
        !(o.doneLabel && i.labels.includes(o.doneLabel)),
    )
    .sort((a, b) => prio(a.labels) - prio(b.labels) || Date.parse(a.updatedAt) - Date.parse(b.updatedAt))
    .slice(0, o.max);
}

const MAX_ROWS = 8;
const TITLE_MAX = 72;

const T = {
  vi: {
    title: "Báo cáo hằng ngày",
    yesterday: "Hôm qua",
    today: "Hôm nay",
    blockers: "Vướng mắc",
    none: "Không có",
    noActivity: "Không có hoạt động",
    more: (n: number) => `…và ${n} mục nữa`,
    unavailable: (s: string) => `(không lấy được dữ liệu: ${s})`,
    src: { merged: "PR đã merge", closed: "issue đã đóng", openPrs: "PR đang mở", next: "việc tiếp theo" },
    labels: {
      merged: "PR đã merge",
      closed: "Issue đã đóng",
      activity: "Hoạt động",
      openPrs: "PR đang mở",
      next: "Việc dự kiến",
    },
    summary: (m: number, c: number, o: number) => `${m} PR đã merge · ${c} issue đã đóng · ${o} PR đang mở`,
  },
  en: {
    title: "Daily report",
    yesterday: "Yesterday",
    today: "Today",
    blockers: "Blockers",
    none: "None",
    noActivity: "No activity",
    more: (n: number) => `…and ${n} more`,
    unavailable: (s: string) => `(data unavailable: ${s})`,
    src: { merged: "merged PRs", closed: "closed issues", openPrs: "open PRs", next: "next items" },
    labels: {
      merged: "Merged PRs",
      closed: "Closed issues",
      activity: "Activity",
      openPrs: "Open PRs",
      next: "Planned",
    },
    summary: (m: number, c: number, o: number) => `${m} PRs merged · ${c} issues closed · ${o} open PRs`,
  },
} as const;

const prLine = (p: Pr) => `#${p.number} ${truncate(p.title, TITLE_MAX)}${p.isDraft ? " (draft)" : ""}`;
const prioLabel = (labels: string[]) => labels.find((l) => /^P[1-3]$/.test(l));

/** The lists of one section, a blank line apart. */
const spaced = (...lists: string[][]): string[] =>
  lists.filter((l) => l.length > 0).flatMap((l, i) => (i > 0 ? ["", ...l] : l));

export function renderReport(r: Report, lang: Lang): string {
  const t = T[lang];
  const out: string[] = [];

  const prSection = (label: string, src: string, rows: Pr[] | null): string[] => {
    if (rows === null) return [`${label}: ${t.unavailable(src)}`];
    if (rows.length === 0) return [];
    const lines = [bold(`${label} (${rows.length})`)];
    let budget = MAX_ROWS;
    for (const [repo, ps] of groupBy(rows, (p) => shortRepo(p.repo))) {
      const { shown } = capList(ps, Math.max(budget, 0));
      budget -= shown.length;
      lines.push(` ${repo} (${ps.length})`, ...shown.map((p) => bullet(prLine(p), 3)));
      if (shown.length < ps.length) lines.push(`   ${t.more(ps.length - shown.length)}`);
    }
    return lines;
  };

  const listSection = <X>(label: string, src: string, rows: X[] | null, fmt: (x: X) => string): string[] => {
    if (rows === null) return [`${label}: ${t.unavailable(src)}`];
    if (rows.length === 0) return [];
    const { shown, more } = capList(rows, MAX_ROWS);
    return [
      bold(`${label} (${rows.length})`),
      ...shown.map((x) => bullet(fmt(x))),
      ...(more ? [` ${t.more(more)}`] : []),
    ];
  };

  const mergedN = r.yesterday.merged?.length ?? 0;
  const closedN = r.yesterday.closed?.length ?? 0;
  const openN = r.today.openPrs?.length ?? 0;
  out.push(`📋 ${bold(`${t.title} ${formatDate(r.date, lang)}`)}`, t.summary(mergedN, closedN, openN), "");

  out.push(`✅ ${bold(t.yesterday)}`);
  const y = spaced(
    prSection(t.labels.merged, t.src.merged, r.yesterday.merged),
    listSection(
      t.labels.closed,
      t.src.closed,
      r.yesterday.closed,
      (i) => `${shortId(i.id)} ${truncate(i.title, TITLE_MAX)}`,
    ),
    listSection(
      t.labels.activity,
      "events",
      r.yesterday.events.length ? r.yesterday.events : [],
      (e) => `${e.kind}${e.detail ? `: ${truncate(e.detail, TITLE_MAX)}` : ""}`,
    ),
  );
  out.push(...y);
  if (
    mergedN === 0 &&
    closedN === 0 &&
    r.yesterday.events.length === 0 &&
    r.yesterday.merged !== null &&
    r.yesterday.closed !== null
  )
    out.push(` ${t.noActivity}`);

  out.push("", `🚧 ${bold(t.today)}`);
  out.push(
    ...spaced(
      prSection(t.labels.openPrs, t.src.openPrs, r.today.openPrs),
      listSection(t.labels.next, t.src.next, r.today.nextItems, (i) => {
        const p = prioLabel(i.labels);
        return `${shortId(i.id)} ${truncate(i.title, TITLE_MAX)}${p ? ` [${p}]` : ""}`;
      }),
    ),
  );
  if (
    openN === 0 &&
    (r.today.nextItems?.length ?? 0) === 0 &&
    r.today.openPrs !== null &&
    r.today.nextItems !== null
  )
    out.push(` ${t.none}`);

  out.push("", `⚠️ ${bold(t.blockers)}`);
  out.push(...(r.blockers.length ? r.blockers.map((b) => bullet(b)) : [` ${t.none}`]));
  return out.join("\n");
}
