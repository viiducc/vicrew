import type { InboxEvent } from "./events/types";
import { bullet, capList, cleanLine, type Lang, shortRepo, truncate } from "./format";
import { renderReport } from "./report";

const L = <A>(lang: Lang, vi: A, en: A): A => (lang === "vi" ? vi : en);
const mr = (repo: string, n: number, title: string) => `${shortRepo(repo)} #${n} ${truncate(title, 72)}`;

export function renderMrOpened(
  m: {
    repo: string;
    number: number;
    title: string;
    url: string;
    ticket?: string;
    scan?: "pass" | "fail" | "incomplete" | "off";
    verify?: "pass" | "fail" | "off";
  },
  lang: Lang,
): string {
  const scan = {
    pass: L(lang, "đạt", "passed"),
    fail: L(lang, "có lỗi chặn", "blocking findings"),
    incomplete: L(lang, "chưa đầy đủ", "incomplete"),
    off: L(lang, "tắt", "off"),
  };
  return [
    `🔀 ${L(lang, "Đã mở MR", "MR opened")}`,
    mr(m.repo, m.number, m.title),
    ...(m.ticket ? [`${L(lang, "Ticket", "Ticket")}: ${m.ticket}`] : []),
    `${L(lang, "Quét bảo mật", "Security scan")}: ${scan[m.scan ?? "off"]}`,
    ...(m.verify && m.verify !== "off"
      ? [`QA: ${m.verify === "pass" ? L(lang, "đạt", "passed") : L(lang, "lỗi", "failed")}`]
      : []),
    m.url,
  ].join("\n");
}

export function renderReviewResult(
  r: {
    repo: string;
    number: number;
    title: string;
    url: string;
    verdict: "pass" | "blocked" | "needs-human";
    round?: number;
    summary?: string;
  },
  lang: Lang,
): string {
  const head = {
    pass: `✅ ${L(lang, "Review đạt", "Review passed")}`,
    blocked: `⛔ ${L(lang, "Review chặn merge, đang sửa", "Review blocked the merge, fixing")}`,
    "needs-human": `🙋 ${L(lang, "Cần người merge hoặc quyết định", "Needs a human to merge or decide")}`,
  }[r.verdict];
  return [
    head + (r.round ? ` (${L(lang, "vòng", "round")} ${r.round})` : ""),
    mr(r.repo, r.number, r.title),
    ...(r.summary ? [truncate(r.summary, 300)] : []),
    r.url,
  ].join("\n");
}

export function renderBuildStatus(
  b: { app: string; branch: string; status: "success" | "failed" | "running"; url?: string; detail?: string },
  lang: Lang,
): string {
  const head = {
    success: `🟢 ${L(lang, "Build thành công", "Build succeeded")}`,
    failed: `🔴 ${L(lang, "Build lỗi", "Build failed")}`,
    running: `🟡 ${L(lang, "Đang build", "Build running")}`,
  }[b.status];
  return [
    head,
    `${b.app} · ${b.branch}`,
    ...(b.detail ? [truncate(b.detail, 300)] : []),
    ...(b.url ? [b.url] : []),
  ].join("\n");
}

export function renderTicketUpdate(
  t: { id: string; title: string; state: "started" | "done" | "blocked"; note?: string; url?: string },
  lang: Lang,
): string {
  const head = {
    started: `▶️ ${L(lang, "Bắt đầu ticket", "Started ticket")}`,
    done: `🎉 ${L(lang, "Xong ticket", "Finished ticket")}`,
    blocked: `🛑 ${L(lang, "Ticket bị vướng", "Ticket blocked")}`,
  }[t.state];
  return [
    head,
    `${t.id} ${truncate(t.title, 72)}`,
    ...(t.note ? [truncate(t.note, 300)] : []),
    ...(t.url ? [t.url] : []),
  ].join("\n");
}

export function renderSecurityFindings(
  s: { repo: string; ok: boolean; blocking: number; total: number; top: string[] },
  lang: Lang,
): string {
  const { shown, more } = capList(s.top, 5);
  return [
    s.ok
      ? `🛡️ ${L(lang, "Quét bảo mật đạt", "Security scan passed")}`
      : `🚨 ${L(lang, "Quét bảo mật phát hiện lỗi", "Security scan found problems")}`,
    `${shortRepo(s.repo)} · ${s.total} ${L(lang, "phát hiện", "findings")}, ${s.blocking} ${L(lang, "chặn", "blocking")}`,
    ...shown.map((x) => bullet(truncate(x, 100))),
    ...(more ? [` ${L(lang, `…và ${more} mục nữa`, `…and ${more} more`)}`] : []),
  ].join("\n");
}

export function renderIdleWork(w: { activity: string; outcome: string }, lang: Lang): string {
  return [
    `💤 ${L(lang, "Rảnh việc, đang làm", "Idle, working on")}`,
    truncate(w.activity, 100),
    `${L(lang, "Kết quả", "Result")}: ${truncate(w.outcome, 200)}`,
  ].join("\n");
}

export function renderWeekly(
  w: { week: string; merged: number; closed: number; fixRounds: number; highlights: string[] },
  lang: Lang,
): string {
  const { shown, more } = capList(w.highlights, 6);
  return [
    `📊 ${L(lang, "Tổng kết tuần", "Weekly summary")} ${w.week}`,
    `${w.merged} ${L(lang, "PR đã merge", "PRs merged")} · ${w.closed} ${L(lang, "issue đã đóng", "issues closed")} · ${w.fixRounds} ${L(lang, "vòng sửa theo review", "review fix rounds")}`,
    ...shown.map((x) => bullet(truncate(x, 90))),
    ...(more ? [` ${L(lang, `…và ${more} mục nữa`, `…and ${more} more`)}`] : []),
  ].join("\n");
}

export function renderAlert(a: { what: string; action: string }, lang: Lang): string {
  return [
    `🚨 ${L(lang, "Cần chú ý", "Needs attention")}`,
    truncate(a.what, 200),
    `${L(lang, "Việc cần làm", "Next step")}: ${truncate(a.action, 200)}`,
  ].join("\n");
}

/** One card for the events of one ticket or PR. `summary` is already plain text. */
export function renderEvent(
  g: { events: InboxEvent[]; summary: string; excerpt: boolean },
  lang: Lang,
): string {
  const { events } = g;
  const newest = events.reduce((a, b) => (Date.parse(b.createdAt) > Date.parse(a.createdAt) ? b : a));
  const opened = events.find((e) => e.kind === "ticket_opened");
  const state = (["changes_requested", "approved"] as const).find((s) =>
    events.some((e) => e.reviewState === s),
  );
  const icon = state === "changes_requested" ? "⛔" : state === "approved" ? "✅" : opened ? "🆕" : "💬";
  const did =
    state === "changes_requested"
      ? L(lang, "yêu cầu sửa", "requested changes")
      : state === "approved"
        ? L(lang, "đã duyệt", "approved")
        : opened
          ? L(lang, "mở ticket", "opened a ticket")
          : L(lang, "bình luận", "commented");
  const { shown, more } = capList([...new Set(events.map((e) => e.author))], 3);
  const who = shown.join(", ") + (more ? ` +${more}` : "");
  const what =
    events.length === 1 ? `${who} ${did}` : `${who}: ${events.length} ${L(lang, "cập nhật", "updates")}`;
  const title = opened ? cleanLine(opened.title, 100) : "";
  return [
    `${icon} ${shortRepo(newest.repo)}#${newest.number} · ${what}`,
    ...(title ? [title] : []),
    ...(g.summary ? [`${g.excerpt ? L(lang, "Trích: ", "Excerpt: ") : ""}${g.summary}`] : []),
    newest.url,
  ].join("\n");
}

/** Many events in one message; each group is one ticket or PR. */
export function renderEventDigest(groups: InboxEvent[][], lang: Lang): string {
  const total = groups.reduce((n, g) => n + g.length, 0);
  const { shown, more } = capList(groups, 10);
  return [
    `🗂️ ${total} ${L(lang, "cập nhật ở", total === 1 ? "update in" : "updates in")} ${groups.length} ${L(lang, "nơi", groups.length === 1 ? "place" : "places")}`,
    ...shown.flatMap(([e, ...rest]) =>
      e
        ? [
            bullet(
              `${shortRepo(e.repo)}#${e.number} (${rest.length + 1}) ${cleanLine(e.title, 60)}`.trimEnd(),
              0,
            ),
          ]
        : [],
    ),
    ...(more ? [L(lang, `…và ${more} mục nữa`, `…and ${more} more`)] : []),
  ].join("\n");
}

export const TEMPLATE_NAMES = [
  "daily",
  "mr-opened",
  "review-pass",
  "review-blocked",
  "build-failed",
  "ticket-started",
  "ticket-done",
  "ticket-blocked",
  "security",
  "idle",
  "weekly",
  "alert",
  "event",
  "event-digest",
] as const;
export type TemplateName = (typeof TEMPLATE_NAMES)[number];

const sampleEvent: InboxEvent = {
  key: "comment:1",
  kind: "pr_comment",
  repo: "acme/shop-web",
  number: 128,
  title: "feat: apply discount on checkout",
  url: "https://github.com/acme/shop-web/pull/128#issuecomment-1",
  author: "lan",
  authorIsBot: false,
  body: "",
  createdAt: "2026-12-13T00:00:00Z",
};
const pr = {
  repo: "acme/shop-web",
  number: 128,
  title: "feat: apply discount on checkout",
  url: "https://github.com/acme/shop-web/pull/128",
};

export const SAMPLES: Record<TemplateName, (lang: Lang) => string> = {
  daily: (lang) =>
    renderReport(
      {
        date: "2026-12-13",
        yesterday: {
          events: [],
          merged: [
            { ...pr, number: 127, title: "fix: rounding on invoice totals", state: "merged", isDraft: false },
            { ...pr, number: 126, title: "chore: bump dependencies", state: "merged", isDraft: false },
            {
              repo: "acme/shop-api",
              number: 54,
              title: "feat: webhook retries",
              url: "u",
              state: "merged",
              isDraft: false,
            },
          ],
          closed: [
            {
              id: "acme/shop-tickets#44",
              title: "Allow negative customer balance",
              url: "u",
              labels: [],
              updatedAt: "",
            },
          ],
        },
        today: {
          openPrs: [{ ...pr, state: "open", isDraft: false }],
          nextItems: [
            {
              id: "acme/shop-tickets#51",
              title: "Stock-in totals do not add up",
              url: "u",
              labels: ["P1"],
              updatedAt: "",
            },
          ],
        },
        blockers: [],
      },
      lang,
    ),
  "mr-opened": (lang) => renderMrOpened({ ...pr, ticket: "#51", scan: "pass" }, lang),
  "review-pass": (lang) => renderReviewResult({ ...pr, verdict: "pass", round: 1 }, lang),
  "review-blocked": (lang) =>
    renderReviewResult(
      {
        ...pr,
        verdict: "blocked",
        round: 2,
        summary: "Missing validation when the discount exceeds the total.",
      },
      lang,
    ),
  "build-failed": (lang) =>
    renderBuildStatus(
      {
        app: "Shop mobile",
        branch: "develop",
        status: "failed",
        detail: "Gradle: compileReleaseKotlin failed",
        url: "https://example.com/build/812",
      },
      lang,
    ),
  "ticket-started": (lang) =>
    renderTicketUpdate(
      {
        id: "#51",
        title: "Stock-in totals do not add up",
        state: "started",
        url: "https://github.com/acme/shop-tickets/issues/51",
      },
      lang,
    ),
  "ticket-done": (lang) =>
    renderTicketUpdate(
      {
        id: "#51",
        title: "Stock-in totals do not add up",
        state: "done",
        note: "Verified against the reference product. MR merged by the owner.",
      },
      lang,
    ),
  "ticket-blocked": (lang) =>
    renderTicketUpdate(
      {
        id: "#52",
        title: "Export invoices to PDF",
        state: "blocked",
        note: "Needs a decision: which paper size?",
      },
      lang,
    ),
  security: (lang) =>
    renderSecurityFindings(
      {
        repo: "acme/shop-web",
        ok: false,
        blocking: 1,
        total: 3,
        top: [
          "[high] gitleaks aws-access-key src/config.ts:12",
          "[medium] semgrep insecure-random src/id.ts:4",
        ],
      },
      lang,
    ),
  idle: (lang) =>
    renderIdleWork(
      {
        activity: "Writing the spec for the returns flow",
        outcome: "docs/returns.md drafted, 3 open questions",
      },
      lang,
    ),
  weekly: (lang) =>
    renderWeekly(
      {
        week: "2026-W50",
        merged: 14,
        closed: 9,
        fixRounds: 5,
        highlights: ["Checkout discounts shipped", "Stock-in totals fixed", "Webhook retries added"],
      },
      lang,
    ),
  alert: (lang) =>
    renderAlert(
      { what: "GitHub CLI is not logged in; reports are incomplete.", action: "Run: gh auth login" },
      lang,
    ),
  event: (lang) =>
    renderEvent(
      {
        events: [sampleEvent],
        summary: L(
          lang,
          "Tổng tiền sai khi có giảm giá, cần sửa trước khi merge.",
          "The total is wrong with a discount; fix it before merging.",
        ),
        excerpt: false,
      },
      lang,
    ),
  "event-digest": (lang) =>
    renderEventDigest(
      [
        [sampleEvent, sampleEvent, sampleEvent],
        [{ ...sampleEvent, repo: "acme/shop-tickets", number: 51, title: "Stock-in totals do not add up" }],
      ],
      lang,
    ),
};
