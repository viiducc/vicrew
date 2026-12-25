import type { OpenPr, Urgent } from "../adapters/reminders/github";
import type { Summary } from "../adapters/summary/claude";
import type { InboxEvent } from "./events/types";
import { bullet, capList, cleanTitle, type Lang, shortRepo, truncate } from "./format";
import { renderReport } from "./report";
import { bold, styled } from "./style";

const L = <A>(lang: Lang, vi: A, en: A): A => (lang === "vi" ? vi : en);

/** Every message has the same shape: a headline block, then blocks of details, one blank line apart. */
const blocks = (...bs: string[][]): string =>
  bs
    .filter((b) => b.length > 0)
    .map((b) => b.join("\n"))
    .join("\n\n");
const ref = (repo: string, n: number) => `${shortRepo(repo)} #${n}`;

const MAX_STUCK = 8;

/** How long ago, in hours up to two days. */
function since(iso: string, now: number, lang: Lang): string {
  const hours = Math.floor((now - Date.parse(iso)) / 3600_000);
  return hours < 48
    ? `${hours} ${L(lang, "giờ", "hours")}`
    : `${Math.floor(hours / 24)} ${L(lang, "ngày", "days")}`;
}

/** Urgent tickets nobody has and PRs that stand still, the oldest first, and which of them the text names. */
export function renderStuck(
  s: { prs: OpenPr[]; tickets: Urgent[]; repo: string; now: number },
  lang: Lang,
): { text: string; prs: OpenPr[]; tickets: Urgent[] } {
  const section = (
    head: string,
    rows: { repo: string; number: number; title: string; at: string }[],
    max: number,
  ) => {
    if (!rows.length) return [];
    const { shown, more } = capList(rows, max);
    return [
      bold(`${head} (${rows.length})`),
      ...shown.map((r) =>
        bullet(`${ref(r.repo, r.number)} ${cleanTitle(r.title, 60)} · ${since(r.at, s.now, lang)}`),
      ),
      ...(more ? [` ${L(lang, `…và ${more} mục nữa`, `…and ${more} more`)}`] : []),
    ];
  };
  const tickets = [...s.tickets].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const prs = [...s.prs].sort((a, b) => Date.parse(a.updatedAt) - Date.parse(b.updatedAt));
  const forTickets = Math.max(MAX_STUCK / 2, MAX_STUCK - s.prs.length);
  const forPrs = MAX_STUCK - Math.min(forTickets, s.tickets.length);
  const text = blocks(
    [`⏰ ${bold(L(lang, "Đang chờ xử lý", "Waiting for someone"))}`],
    section(
      L(lang, "Ticket gấp chưa ai nhận", "Urgent tickets nobody has"),
      tickets.map((t) => ({ ...t, repo: s.repo, at: t.createdAt })),
      forTickets,
    ),
    section(
      L(lang, "PR đứng yên", "PRs standing still"),
      prs.map((p) => ({ ...p, at: p.updatedAt })),
      forPrs,
    ),
  );
  return { text, prs: prs.slice(0, forPrs), tickets: tickets.slice(0, forTickets) };
}

export function renderFailingChecks(prs: OpenPr[], lang: Lang): string {
  return blocks(
    [`❌ ${styled("bad", L(lang, "Kiểm tra tự động bị lỗi", "Checks failed"))}`],
    ...prs.map((p) => [
      `${ref(p.repo, p.number)} ${cleanTitle(p.title, 80)}`,
      `${truncate(p.failing.join(", "), 120)} (commit ${p.head.slice(0, 7)})`,
      p.url,
    ]),
  );
}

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
  return blocks(
    [
      `🔀 ${bold(L(lang, "Đã mở MR", "MR opened"))}`,
      cleanTitle(m.title, 90),
      ref(m.repo, m.number) + (m.ticket ? ` · ticket ${m.ticket}` : ""),
    ],
    [
      `${L(lang, "Quét bảo mật", "Security scan")}: ${scan[m.scan ?? "off"]}`,
      ...(m.verify && m.verify !== "off"
        ? [`QA: ${m.verify === "pass" ? L(lang, "đạt", "passed") : L(lang, "lỗi", "failed")}`]
        : []),
    ],
    [m.url],
  );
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
    /** The owner asked for this fix; no reviewer blocked anything. */
    asked?: boolean;
  },
  lang: Lang,
): string {
  const round = r.round ? ` (${L(lang, "vòng", "round")} ${r.round})` : "";
  const head = {
    pass: `✅ ${styled("good", L(lang, "Review đạt", "Review passed") + round)}`,
    blocked: `⛔ ${styled("bad", L(lang, "Review chặn merge, đang sửa", "Review blocked the merge, fixing") + round)}`,
    "needs-human": `🙋 ${styled("warn", L(lang, "Cần người merge hoặc quyết định", "Needs a human to merge or decide") + round)}`,
  }[r.verdict];
  const title = r.asked
    ? `🔧 ${styled("good", L(lang, "Đã sửa theo yêu cầu", "Fixed as you asked") + round)}`
    : head;
  return blocks(
    [title, cleanTitle(r.title, 90), ref(r.repo, r.number)],
    r.summary ? [truncate(r.summary, 300)] : [],
    [r.url],
  );
}

export function renderBuildStatus(
  b: { app: string; branch: string; status: "success" | "failed" | "running"; url?: string; detail?: string },
  lang: Lang,
): string {
  const head = {
    success: `🟢 ${styled("good", L(lang, "Build thành công", "Build succeeded"))}`,
    failed: `🔴 ${styled("bad", L(lang, "Build lỗi", "Build failed"))}`,
    running: `🟡 ${bold(L(lang, "Đang build", "Build running"))}`,
  }[b.status];
  return blocks(
    [head, `${b.app} · ${b.branch}`],
    b.detail ? [truncate(b.detail, 300)] : [],
    b.url ? [b.url] : [],
  );
}

export function renderTicketUpdate(
  t: { id: string; title: string; state: "started" | "done" | "blocked"; note?: string; url?: string },
  lang: Lang,
): string {
  const head = {
    started: `▶️ ${bold(`${L(lang, "Bắt đầu ticket", "Started ticket")} ${t.id}`)}`,
    done: `🎉 ${styled("good", `${L(lang, "Xong ticket", "Finished ticket")} ${t.id}`)}`,
    blocked: `🛑 ${styled("bad", `${L(lang, "Ticket bị vướng", "Ticket blocked")} ${t.id}`)}`,
  }[t.state];
  return blocks([head, cleanTitle(t.title, 90)], t.note ? [truncate(t.note, 300)] : [], t.url ? [t.url] : []);
}

export function renderSecurityFindings(
  s: { repo: string; ok: boolean; blocking: number; total: number; top: string[] },
  lang: Lang,
): string {
  const { shown, more } = capList(s.top, 5);
  return blocks(
    [
      s.ok
        ? `🛡️ ${styled("good", L(lang, "Quét bảo mật đạt", "Security scan passed"))}`
        : `🚨 ${styled("bad", L(lang, "Quét bảo mật phát hiện lỗi", "Security scan found problems"))}`,
      `${shortRepo(s.repo)} · ${s.total} ${L(lang, "phát hiện", "findings")}, ${s.blocking} ${L(lang, "chặn", "blocking")}`,
    ],
    [
      ...shown.map((x) => bullet(truncate(x, 100), 0)),
      ...(more ? [L(lang, `…và ${more} mục nữa`, `…and ${more} more`)] : []),
    ],
  );
}

export function renderIdleWork(w: { activity: string; outcome: string }, lang: Lang): string {
  return blocks(
    [`💤 ${bold(L(lang, "Rảnh việc, đang làm", "Idle, working on"))}`, truncate(w.activity, 100)],
    [`${L(lang, "Kết quả", "Result")}: ${truncate(w.outcome, 200)}`],
  );
}

export function renderWeekly(
  w: { week: string; merged: number; closed: number; fixRounds: number; highlights: string[] },
  lang: Lang,
): string {
  const { shown, more } = capList(w.highlights, 6);
  return blocks(
    [
      `📊 ${bold(`${L(lang, "Tổng kết tuần", "Weekly summary")} ${w.week}`)}`,
      `${w.merged} ${L(lang, "PR đã merge", "PRs merged")} · ${w.closed} ${L(lang, "issue đã đóng", "issues closed")} · ${w.fixRounds} ${L(lang, "vòng sửa theo review", "review fix rounds")}`,
    ],
    [
      ...shown.map((x) => bullet(truncate(x, 90), 0)),
      ...(more ? [L(lang, `…và ${more} mục nữa`, `…and ${more} more`)] : []),
    ],
  );
}

export function renderAlert(a: { what: string; action: string }, lang: Lang): string {
  return blocks(
    [`🚨 ${styled("bad", L(lang, "Cần chú ý", "Needs attention"))}`, truncate(a.what, 200)],
    [`👉 ${bold(L(lang, "Việc cần làm:", "Next step:"))} ${truncate(a.action, 200)}`],
  );
}

/** The page itself: the part after # makes a link three lines long on a phone. */
export const pageUrl = (url: string) => url.split("#")[0] as string;
const authorsOf = (events: InboxEvent[]) => {
  const { shown, more } = capList([...new Set(events.map((e) => e.author))], 3);
  return shown.join(", ") + (more ? ` +${more}` : "");
};
const isComment = (e: InboxEvent) =>
  e.kind !== "ticket_opened" && (e.reviewState === undefined || e.reviewState === "commented");
const countOf = (events: InboxEvent[], lang: Lang) => {
  const n = events.length;
  return events.every(isComment)
    ? `${n} ${L(lang, "bình luận", n === 1 ? "comment" : "comments")}`
    : `${n} ${L(lang, "cập nhật", n === 1 ? "update" : "updates")}`;
};

/** One card for the events of one ticket or PR, without its link. The summary is already plain text. */
export function renderEvent(g: { events: InboxEvent[]; summary: Summary }, lang: Lang): string {
  const { events, summary } = g;
  const first = events[0] as InboxEvent;
  const opened = events.some((e) => e.kind === "ticket_opened");
  const state = (["changes_requested", "approved"] as const).find((s) =>
    events.some((e) => e.reviewState === s),
  );
  const icon = state === "changes_requested" ? "⛔" : state === "approved" ? "✅" : opened ? "🆕" : "💬";
  const did =
    state === "changes_requested"
      ? styled("bad", L(lang, "yêu cầu sửa", "requested changes"))
      : state === "approved"
        ? styled("good", L(lang, "đã duyệt", "approved"))
        : opened
          ? L(lang, "mở ticket", "opened a ticket")
          : L(lang, "bình luận", "commented");
  const place = ref(first.repo, first.number);
  const title = cleanTitle(events.find((e) => e.title)?.title ?? "", 90);
  // several events: say how many, and still name the one that decides
  const what =
    events.length === 1
      ? `${authorsOf(events)} ${did}`
      : `${authorsOf(events)} · ${countOf(events, lang)}${state ? ` · ${did}` : ""}`;
  return blocks(
    [`${icon} ${bold(title || place)}`, title ? `${what} · ${place}` : what],
    summary.text ? [`${summary.excerpt ? L(lang, "Trích: ", "Excerpt: ") : ""}${summary.text}`] : [],
    summary.todo.length
      ? [`👉 ${bold(L(lang, "Cần làm:", "To do:"))}`, ...summary.todo.map((x) => bullet(x, 0))]
      : [],
  );
}

/** Many events in one message; each group is one ticket or PR. */
export function renderEventDigest(groups: InboxEvent[][], lang: Lang): string {
  const total = groups.reduce((n, g) => n + g.length, 0);
  const { shown, more } = capList(groups, 8);
  return blocks(
    [`🗂️ ${bold(`${total} ${L(lang, "cập nhật mới", total === 1 ? "new update" : "new updates")}`)}`],
    ...shown.map((events) => {
      const e = events[0] as InboxEvent;
      return [
        bold(`#${e.number} ${cleanTitle(e.title, 60)}`.trimEnd()),
        `${shortRepo(e.repo)} · ${authorsOf(events)} · ${countOf(events, lang)}`,
        pageUrl(e.url),
      ];
    }),
    more ? [L(lang, `…và ${more} mục nữa`, `…and ${more} more`)] : [],
  );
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
    `${renderEvent(
      {
        events: [sampleEvent],
        summary: {
          text: L(lang, "Tổng tiền sai khi có mã giảm giá.", "The total is wrong with a discount code."),
          todo: L(
            lang,
            ["Sửa trước khi merge", "Thêm test cho giỏ hàng có mã giảm giá"],
            ["Fix it before merging", "Add a test for a cart with a discount code"],
          ),
          excerpt: false,
        },
      },
      lang,
    )}\n\n${pageUrl(sampleEvent.url)}`,
  "event-digest": (lang) =>
    renderEventDigest(
      [
        [sampleEvent, sampleEvent, sampleEvent],
        [
          {
            ...sampleEvent,
            repo: "acme/shop-tickets",
            number: 51,
            title: "Stock-in totals do not add up",
            url: "https://github.com/acme/shop-tickets/issues/51",
          },
        ],
      ],
      lang,
    ),
};
