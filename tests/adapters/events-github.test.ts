import { expect, test } from "bun:test";
import { collectEvents } from "../../src/adapters/events/github";
import { Store } from "../../src/core/state";
import type { Runner } from "../../src/util/exec";

type Row = Record<string, unknown>;
const T0 = Date.UTC(2026, 0, 10, 8, 0, 0);
const at = (min: number, sec = 0) =>
  new Date(T0 + min * 60_000 + sec * 1000).toISOString().replace(".000", "");
const user = (login: string, type = "User") => ({ login, type });

/** A small GitHub: rows per repo and stream, sorted, filtered by `since` and paged like the real API. */
function github() {
  const data: Record<
    string,
    { issues: Row[]; comments: Row[]; inline: Row[]; pulls: Row[]; reviews: Row[] }
  > = {};
  const repo = (r: string) => {
    data[r] ??= { issues: [], comments: [], inline: [], pulls: [], reviews: [] };
    return data[r];
  };
  const calls: string[][] = [];
  const fail = new Set<string>();
  const runner: Runner = async (cmd) => {
    calls.push(cmd);
    const url = new URL(`https://x/${cmd[2]}`);
    const [, , owner, name, ...rest] = url.pathname.split("/");
    const r = `${owner}/${name}`;
    const path = rest.join("/");
    if ([...fail].some((f) => `${r}/${path}`.startsWith(f)))
      return { code: 1, stdout: "", stderr: "gh: HTTP 404\nbody text here" };
    const q = url.searchParams;
    const d = repo(r);
    const one = /^issues\/(\d+)$/.exec(path);
    if (one) return { code: 0, stdout: JSON.stringify({ title: `title ${one[1]}` }), stderr: "" };
    const rev = /^pulls\/(\d+)\/reviews$/.exec(path);
    let rows = rev
      ? d.reviews.filter((x) => x.pr === Number(rev[1]))
      : ({ issues: d.issues, "issues/comments": d.comments, "pulls/comments": d.inline, pulls: d.pulls }[
          path
        ] ?? []);
    const u = (x: Row) => String(x.updated_at);
    const since = q.get("since");
    if (since) rows = rows.filter((x) => u(x) >= since);
    if (q.get("sort") === "updated")
      rows = [...rows].sort((a, b) => u(a).localeCompare(u(b)) * (q.get("direction") === "desc" ? -1 : 1));
    const per = Number(q.get("per_page"));
    const page = Number(q.get("page"));
    return { code: 0, stdout: JSON.stringify(rows.slice((page - 1) * per, page * per)), stderr: "" };
  };
  return { repo, calls, fail, runner };
}

let id = 0;
const issue = (n: number, t: string, over: Row = {}): Row => ({
  id: ++id,
  number: n,
  title: `issue ${n}`,
  body: "b",
  html_url: `https://github.com/o/web/issues/${n}`,
  user: user("lan"),
  created_at: t,
  updated_at: t,
  ...over,
});
const comment = (n: number, t: string, over: Row = {}): Row => ({
  id: ++id,
  body: "hello",
  html_url: `https://github.com/o/web/issues/${n}#issuecomment-${id}`,
  issue_url: `https://api.github.com/repos/o/web/issues/${n}`,
  user: user("lan"),
  created_at: t,
  updated_at: t,
  ...over,
});

function setup(repos = ["o/web"]) {
  const gh = github();
  const store = new Store(":memory:");
  const logs: string[] = [];
  let now = T0;
  const run = async (min: number, commit = true) => {
    now = T0 + min * 60_000;
    const r = await collectEvents({
      runner: gh.runner,
      store,
      repos,
      now: () => now,
      log: (m) => logs.push(m),
    });
    if (commit) r.commit();
    return r.events;
  };
  return { gh, store, logs, run };
}
const sinces = (calls: string[][], path: string) =>
  calls
    .filter((c) => c[2]?.startsWith(`${path}?`))
    .map((c) => new URL(`https://x/${c[2]}`).searchParams.get("since"));

test("the first run only marks the start; older comments never come back, even when edited", async () => {
  const s = setup();
  s.gh.repo("o/web").comments.push(comment(1, at(-60)));
  expect(await s.run(0)).toEqual([]);
  s.gh.repo("o/web").comments[0] = comment(1, at(-60), { updated_at: at(3) });
  s.gh.repo("o/web").issues.push(issue(1, at(-90), { updated_at: at(3) }));
  expect(await s.run(4)).toEqual([]);
});

test("each stream gives its event with kind, author, link, title and review state", async () => {
  const s = setup();
  await s.run(0);
  const d = s.gh.repo("o/web");
  d.issues.push(issue(5, at(1)), issue(7, at(1), { pull_request: {}, title: "the PR" }));
  d.comments.push(
    comment(5, at(1)),
    comment(7, at(1), {
      html_url: "https://github.com/o/web/pull/7#issuecomment-9",
      user: user("ci", "Bot"),
    }),
  );
  d.inline.push(
    comment(7, at(1), {
      issue_url: undefined,
      pull_request_url: "https://api.github.com/repos/o/web/pulls/7",
      html_url: "https://github.com/o/web/pull/7#discussion_r1",
      user: null,
    }),
  );
  d.pulls.push(issue(7, at(-50), { title: "the PR", updated_at: at(1) }));
  d.reviews.push(
    ...["CHANGES_REQUESTED", "PENDING", "DISMISSED"].map((state) => ({
      id: ++id,
      pr: 7,
      state,
      body: "",
      user: user("minh"),
      html_url: "https://github.com/o/web/pull/7#pullrequestreview-1",
      submitted_at: at(1),
    })),
  );
  const got = await s.run(2);
  expect(got.map((e) => [e.kind, e.number, e.title, e.author, e.authorIsBot, e.reviewState])).toEqual([
    ["ticket_opened", 5, "issue 5", "lan", false, undefined],
    ["ticket_comment", 5, "issue 5", "lan", false, undefined],
    ["pr_comment", 7, "the PR", "ci", true, undefined],
    ["review_comment", 7, "the PR", "ghost", false, undefined],
    ["review_submitted", 7, "the PR", "minh", false, "changes_requested"],
  ]);
  expect(new Set(got.map((e) => e.key.split(":")[0]))).toEqual(
    new Set(["issue", "comment", "review_comment", "review"]),
  );
  expect(got.every((e) => e.repo === "o/web" && e.url.startsWith("https://github.com/o/web/"))).toBe(true);
});

test("the next run looks back 5 minutes from the last row, never before the start", async () => {
  const s = setup();
  await s.run(0);
  s.gh.repo("o/web").comments.push(comment(1, at(2)));
  await s.run(3);
  s.gh.repo("o/web").comments.push(comment(1, at(20)));
  await s.run(21);
  await s.run(22);
  expect(sinces(s.gh.calls, "repos/o/web/issues/comments")).toEqual([at(0), at(0), at(15)]);
});

test("230 new comments over three pages all arrive", async () => {
  const s = setup();
  await s.run(0);
  for (let i = 0; i < 230; i++) s.gh.repo("o/web").comments.push(comment(1, at(1, i % 60)));
  expect(new Set((await s.run(5)).map((e) => e.key)).size).toBe(230);
});

test("more than 10 pages: the rest arrives on the next run", async () => {
  const s = setup();
  await s.run(0);
  for (let i = 0; i < 1150; i++) s.gh.repo("o/web").comments.push(comment(1, at(0, i)));
  const keys = new Set((await s.run(30)).map((e) => e.key));
  expect(keys.size).toBe(1000);
  for (const e of await s.run(32)) keys.add(e.key);
  expect(keys.size).toBe(1150);
});

test("a failing stream or repo keeps its place and does not stop the others", async () => {
  const s = setup(["o/web", "o/gone"]);
  await s.run(0);
  s.gh.repo("o/web").comments.push(comment(1, at(1)));
  s.gh.repo("o/web").issues.push(issue(3, at(1)));
  s.gh.fail.add("o/gone/");
  s.gh.fail.add("o/web/issues/comments");
  expect((await s.run(2)).map((e) => e.kind)).toEqual(["ticket_opened"]);
  expect(s.logs.some((l) => l.includes("o/gone"))).toBe(true);
  expect(s.logs.join("\n")).not.toContain("body text here");
  s.gh.fail.clear();
  expect((await s.run(4)).some((e) => e.kind === "ticket_comment")).toBe(true);
});

test("a title not seen in the run is asked for once per number; a failed lookup keeps the event", async () => {
  const s = setup();
  await s.run(0);
  s.gh.repo("o/web").comments.push(comment(8, at(1)), comment(8, at(1)), comment(9, at(1)));
  s.gh.fail.add("o/web/issues/9");
  const got = await s.run(2);
  expect(got.map((e) => e.title)).toEqual(["title 8", "title 8", ""]);
  expect(s.gh.calls.filter((c) => c[2] === "repos/o/web/issues/8")).toHaveLength(1);
});

test("without commit the next run returns the same events", async () => {
  const s = setup();
  await s.run(0);
  s.gh.repo("o/web").comments.push(comment(1, at(1)), comment(1, at(30)));
  const a = await s.run(31, false);
  expect((await s.run(33)).map((e) => e.key)).toEqual(a.map((e) => e.key));
});

test("collecting only reads", async () => {
  const s = setup();
  await s.run(0);
  s.gh.repo("o/web").comments.push(comment(1, at(1)));
  await s.run(2);
  expect(s.gh.calls.length).toBeGreaterThan(4);
  for (const c of s.gh.calls) {
    expect(c.slice(0, 2)).toEqual(["gh", "api"]);
    expect(c).toHaveLength(3); // the path and no flag: a GET
  }
});

test("an inline comment says which line it is about", async () => {
  const s = setup();
  await s.run(0);
  const inline = (over: Row) =>
    comment(7, at(1), {
      html_url: "https://github.com/o/web/pull/7#discussion_r1",
      path: "src/a.ts",
      ...over,
    });
  s.gh.repo("o/web").inline.push(
    inline({
      line: 12,
      diff_hunk: `@@ -1 +1 @@\n${Array.from({ length: 9 }, (_, i) => `+l${i}`).join("\n")}`,
    }),
    inline({ line: null, original_line: 4, diff_hunk: "+x" }),
  );
  const got = await s.run(2);
  expect(got[0]).toMatchObject({ path: "src/a.ts", line: 12, hunk: "+l3\n+l4\n+l5\n+l6\n+l7\n+l8" });
  expect(got[1]).toMatchObject({ path: "src/a.ts", line: 4, hunk: "+x" });
});
