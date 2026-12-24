import { repoKey } from "../../core/access";
import type { InboxEvent } from "../../core/events/types";
import type { Store } from "../../core/state";
import type { Runner } from "../../util/exec";
import { ghJson } from "../tracker/github";

type User = { login: string; type?: string } | null;
type Row = { id: number; html_url: string; user: User; body: string | null };
type Issue = Row & {
  number: number;
  title: string;
  created_at: string;
  updated_at: string;
  pull_request?: unknown;
};
type Comment = Row & {
  created_at: string;
  updated_at: string;
  issue_url?: string;
  pull_request_url?: string;
  path?: string;
  line?: number | null;
  original_line?: number | null;
  diff_hunk?: string;
};
type Review = Row & { state: string; submitted_at?: string };

const OVERLAP_MS = 5 * 60_000; // GitHub may list a row a little late; the inbox drops what is already known
const MAX_PAGES = 10;
const REVIEW_STATES: Record<string, InboxEvent["reviewState"]> = {
  APPROVED: "approved",
  CHANGES_REQUESTED: "changes_requested",
  COMMENTED: "commented",
};
/** The end of a diff hunk, which is the code an inline comment is about. */
const lastLines = (hunk: string) => hunk.split("\n").slice(-6).join("\n").slice(-600);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
const lastNumber = (url: string | undefined) => Number(/(\d+)$/.exec(url ?? "")?.[1] ?? 0);

/**
 * New tickets, comments and reviews of each repo since the last committed run, read only and unfiltered.
 * A repo's first run only marks "now" as its start. `commit` saves how far each stream was read: call it
 * after the events are stored, so a crash in between loses nothing.
 */
export async function collectEvents(d: {
  runner: Runner;
  store: Store;
  repos: string[];
  now: () => number;
  log: (m: string) => void;
}): Promise<{ events: InboxEvent[]; commit: () => void }> {
  const events: InboxEvent[] = [];
  const cursors = new Map<string, string>();

  for (const repo of d.repos) {
    const startKey = `events:start:${repoKey(repo)}`;
    const start = Number(d.store.getKv(startKey) ?? "0");
    if (!start) {
      d.store.setKv(startKey, String(Math.floor(d.now() / 1000) * 1000)); // GitHub times have whole seconds
      continue;
    }
    const isNew = (t: string | undefined) => t !== undefined && Date.parse(t) >= start;
    const get = <T>(path: string) => ghJson<T>(d.runner, "events", ["api", `repos/${repo}/${path}`]);
    const titles = new Map<number, string>();
    const titleOf = async (n: number): Promise<string> => {
      if (!titles.has(n))
        try {
          titles.set(n, (await get<{ title: string }>(`issues/${n}`)).title);
        } catch {
          titles.set(n, "");
        }
      return titles.get(n) ?? "";
    };
    const base = (r: Row, prefix: string, number: number, title: string) => ({
      key: `${prefix}:${r.id}`,
      repo,
      number,
      title,
      url: r.html_url,
      author: r.user?.login ?? "ghost",
      authorIsBot: r.user?.type === "Bot",
      body: r.body ?? "",
    });
    /** Runs one stream from its own place; a failure is logged and leaves that place unchanged. */
    const stream = async (name: string, read: (since: string) => Promise<[InboxEvent[], number]>) => {
      const key = `events:since:${repoKey(repo)}:${name}`;
      const since = Math.max(start, Number(d.store.getKv(key) ?? "0"));
      try {
        const [found, next] = await read(iso(since));
        events.push(...found);
        if (next > since) cursors.set(key, String(next));
      } catch (e) {
        d.log(`events: ${name} of ${repo} not read: ${e instanceof Error ? e.message : String(e)}`);
      }
    };
    /** Rows changed since then, oldest first, and where the next run starts. */
    const changed = async <T extends { updated_at: string }>(
      path: string,
      since: string,
    ): Promise<[T[], number]> => {
      const rows: T[] = [];
      let more = true;
      for (let page = 1; more && page <= MAX_PAGES; page++) {
        const got = await get<T[]>(
          `${path}?${path === "issues" ? "state=all&" : ""}sort=updated&direction=asc&since=${since}&per_page=100&page=${page}`,
        );
        rows.push(...got);
        more = got.length === 100;
      }
      const last = Date.parse(rows.at(-1)?.updated_at ?? "") || 0;
      return [rows, more ? last : last - OVERLAP_MS]; // cut short: go on from exactly the last row read
    };
    const comments = (path: string, prefix: string) => async (since: string) => {
      const [rows, next] = await changed<Comment>(path, since);
      const out: InboxEvent[] = [];
      for (const c of rows) {
        if (!isNew(c.created_at)) continue;
        const n = lastNumber(c.issue_url ?? c.pull_request_url);
        const kind = prefix === "review_comment" ? "review_comment" : "ticket_comment";
        out.push({
          ...base(c, prefix, n, await titleOf(n)),
          kind: kind === "ticket_comment" && c.html_url.includes("/pull/") ? "pr_comment" : kind,
          createdAt: c.created_at,
          ...(c.path ? { path: c.path } : {}),
          ...((c.line ?? c.original_line) ? { line: (c.line ?? c.original_line) as number } : {}),
          ...(c.diff_hunk ? { hunk: lastLines(c.diff_hunk) } : {}),
        });
      }
      return [out, next] as [InboxEvent[], number];
    };

    await stream("tickets", async (since) => {
      const [rows, next] = await changed<Issue>("issues", since);
      for (const i of rows) titles.set(i.number, i.title); // a new comment also touches its ticket or PR
      const out = rows
        .filter((i) => !i.pull_request && isNew(i.created_at))
        .map((i) => ({
          ...base(i, "issue", i.number, i.title),
          kind: "ticket_opened" as const,
          createdAt: i.created_at,
        }));
      return [out, next];
    });
    await stream("comments", comments("issues/comments", "comment"));
    await stream("review comments", comments("pulls/comments", "review_comment"));
    await stream("reviews", async (since) => {
      const out: InboxEvent[] = [];
      let newest = 0;
      for (let page = 1; page <= MAX_PAGES; page++) {
        const prs = await get<Issue[]>(
          `pulls?state=all&sort=updated&direction=desc&per_page=50&page=${page}`,
        );
        const touched = prs.filter((p) => Date.parse(p.updated_at) >= Date.parse(since));
        for (const p of touched) {
          newest = Math.max(newest, Date.parse(p.updated_at));
          for (let rp = 1; rp <= MAX_PAGES; rp++) {
            const reviews = await get<Review[]>(`pulls/${p.number}/reviews?per_page=100&page=${rp}`);
            for (const r of reviews) {
              const state = REVIEW_STATES[r.state];
              if (!state || !r.submitted_at || !isNew(r.submitted_at)) continue;
              out.push({
                ...base(r, "review", p.number, p.title),
                kind: "review_submitted",
                createdAt: r.submitted_at,
                reviewState: state,
              });
            }
            if (reviews.length < 100) break;
          }
        }
        if (touched.length < 50) break;
      }
      return [out, newest - OVERLAP_MS];
    });
  }
  return {
    events,
    commit: () => {
      for (const [k, v] of cursors) d.store.setKv(k, v);
    },
  };
}
