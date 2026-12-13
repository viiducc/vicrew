import type { Item } from "../adapters/tracker/types";
import type { Pr } from "../adapters/vcs/types";
import type { Event } from "./state";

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

type Lang = "vi" | "en";
const T = {
  vi: {
    title: "Báo cáo hằng ngày",
    yesterday: "Hôm qua",
    today: "Hôm nay",
    blockers: "Vướng mắc",
    none: "Không có",
    noActivity: "Không có hoạt động",
    unavailable: (s: string) => `(không lấy được dữ liệu: ${s})`,
    src: { merged: "PR đã merge", closed: "issue đã đóng", openPrs: "PR đang mở", next: "việc tiếp theo" },
    labels: {
      merged: "PR đã merge",
      closed: "Issue đã đóng",
      activity: "Hoạt động",
      openPrs: "PR đang mở",
      next: "Việc dự kiến",
    },
  },
  en: {
    title: "Daily report",
    yesterday: "Yesterday",
    today: "Today",
    blockers: "Blockers",
    none: "None",
    noActivity: "No activity",
    unavailable: (s: string) => `(data unavailable: ${s})`,
    src: { merged: "merged PRs", closed: "closed issues", openPrs: "open PRs", next: "next items" },
    labels: {
      merged: "Merged PRs",
      closed: "Closed issues",
      activity: "Activity",
      openPrs: "Open PRs",
      next: "Planned",
    },
  },
} as const;

export function renderReport(r: Report, lang: Lang): string {
  const t = T[lang];
  const out: string[] = [`${t.title} ${r.date}`, ""];

  const section = <X>(label: string, src: string, rows: X[] | null, fmt: (x: X) => string): string[] => {
    if (rows === null) return [`${label}: ${t.unavailable(src)}`];
    if (rows.length === 0) return [];
    return [`${label}:`, ...rows.map((x) => `- ${fmt(x)}`)];
  };

  out.push(`${t.yesterday}`);
  const y = [
    ...section(t.labels.merged, t.src.merged, r.yesterday.merged, (p) => `${p.repo}#${p.number} ${p.title}`),
    ...section(t.labels.closed, t.src.closed, r.yesterday.closed, (i) => `${i.id} ${i.title}`),
    ...section(
      t.labels.activity,
      "events",
      r.yesterday.events.length ? r.yesterday.events : [],
      (e) => `${e.kind}${e.detail ? `: ${e.detail}` : ""}`,
    ),
  ];
  const yesterdayEmpty =
    (r.yesterday.merged?.length ?? 0) === 0 &&
    (r.yesterday.closed?.length ?? 0) === 0 &&
    r.yesterday.events.length === 0;
  out.push(...y);
  if (yesterdayEmpty && r.yesterday.merged !== null && r.yesterday.closed !== null) out.push(t.noActivity);

  out.push("", t.today);
  out.push(
    ...section(t.labels.openPrs, t.src.openPrs, r.today.openPrs, (p) => `${p.repo}#${p.number} ${p.title}`),
    ...section(t.labels.next, t.src.next, r.today.nextItems, (i) => `${i.id} ${i.title}`),
  );
  if (
    (r.today.openPrs?.length ?? 0) === 0 &&
    (r.today.nextItems?.length ?? 0) === 0 &&
    r.today.openPrs !== null &&
    r.today.nextItems !== null
  ) {
    out.push(t.none);
  }

  out.push("", t.blockers);
  out.push(...(r.blockers.length ? r.blockers.map((b) => `- ${b}`) : [t.none]));
  return out.join("\n");
}
