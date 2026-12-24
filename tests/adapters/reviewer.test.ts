import { expect, test } from "bun:test";
import type { Notifier } from "../../src/adapters/notify/types";
import { classifyReview } from "../../src/adapters/review/classify";
import {
  decideVerdict,
  parseFindings,
  renderReviewComment,
  splitDiff,
} from "../../src/adapters/review/findings";
import { checkReviewerCommand, type ReviewerPort, runReviewTick } from "../../src/adapters/review/reviewer";
import { ProfileSchema } from "../../src/core/config";
import { Store } from "../../src/core/state";
import type { Runner } from "../../src/util/exec";

const f = (severity: string) =>
  ({ severity, file: "a.ts", line: 3, message: `${severity} problem` }) as never;

test("decideVerdict: only approve or block. Approve when nothing reaches the threshold; conflicts block", () => {
  const d = (findings: unknown[], o: Record<string, unknown> = {}) =>
    decideVerdict(findings as never, { blockOn: "medium", mergeable: "MERGEABLE", ...o } as never);
  expect(d([]).verdict).toBe("pass");
  expect(d([f("low"), f("info")]).verdict).toBe("pass");
  expect(d([f("low"), f("medium")]).verdict).toBe("blocked");
  expect(d([f("critical")]).verdict).toBe("blocked");
  expect(d([f("medium")], { blockOn: "high" }).verdict).toBe("pass");
  const c = d([], { mergeable: "CONFLICTING" });
  expect(c.verdict).toBe("blocked");
  expect(c.reason).toContain("conflict");
});

test("splitDiff: any size is reviewed: chunks stay within the limit and lose nothing", () => {
  const file = (n: number, lines: number) =>
    `diff --git a/f${n} b/f${n}\n${Array.from({ length: lines }, (_, i) => `+line ${i}`).join("\n")}\n`;
  const diff = [file(1, 50), file(2, 50), file(3, 2000)].join("");
  const chunks = splitDiff(diff, 3000);
  expect(chunks.length).toBeGreaterThan(2);
  for (const c of chunks) expect(c.length).toBeLessThanOrEqual(3000);
  expect(chunks.join("")).toBe(diff);
  expect(splitDiff("tiny", 3000)).toEqual(["tiny"]);
  expect(splitDiff("", 3000)).toEqual([]);
});

test("parseFindings reads JSON from plain, fenced or chatty model output and normalizes severities", () => {
  const j = JSON.stringify({
    summary: "ok",
    findings: [
      { severity: "HIGH", file: "x.ts", line: 4, message: "m" },
      { severity: "weird", message: "n" },
    ],
  });
  for (const raw of [j, `\`\`\`json\n${j}\n\`\`\``, `Here you go:\n${j}\nThanks`]) {
    const r = parseFindings(raw);
    expect(r.summary).toBe("ok");
    expect(r.findings[0]).toMatchObject({ severity: "high", file: "x.ts", line: 4 });
    expect(r.findings[1]?.severity).toBe("medium"); // unknown severities are treated conservatively
  }
  expect(() => parseFindings("no json here")).toThrow();
  expect(() => parseFindings('{"summary":"x"}')).toThrow();
});

test("the comment's headline round-trips through classifyReview in both languages", () => {
  for (const lang of ["vi", "en"] as const)
    for (const verdict of ["pass", "blocked"] as const) {
      const body = renderReviewComment({
        verdict,
        summary: "s",
        findings: [f("medium")],
        marker: "<!-- m -->",
        lang,
      });
      expect(body).toContain("<!-- m -->");
      expect(
        classifyReview([{ body, createdAt: "2026-01-02T00:00:00Z" }], { marker: "<!-- m -->" }).verdict,
      ).toBe(verdict);
    }
});

const cfg = (reviewer: Record<string, unknown> = {}) =>
  ProfileSchema.parse({
    name: "t",
    tracker: { type: "github", repo: "o/t" },
    vcs: { type: "github", repos: ["o/web", "o/api"], integrationBranch: "develop" },
    language: "en",
    reviewer: {
      enabled: true,
      repos: ["o/web"],
      only: "all",
      autoMergeRepos: reviewer.autoMerge === "squash" ? ["o/web"] : [],
      ...reviewer,
    },
  });

type Pr = Record<string, unknown>;
const pr = (n: number, over: Pr = {}): Pr => ({
  number: n,
  title: `t${n}`,
  url: `u${n}`,
  isDraft: false,
  isCrossRepository: false,
  labels: [],
  headRefOid: `sha${n}`,
  headRefName: `bot/${n}`,
  baseRefName: "develop",
  mergeable: "MERGEABLE",
  ...over,
});

function rig(
  o: {
    prs?: Pr[];
    findings?: unknown[];
    reviewFails?: boolean;
    failApprove?: boolean;
    reviewer?: Record<string, unknown>;
    diff?: string;
    access?: Record<string, "read" | "comment" | "write">;
    repos?: string[];
    notifyFails?: boolean;
  } = {},
) {
  const store = new Store(":memory:");
  const cmds: string[][] = [];
  const sent: string[] = [];
  const logs: string[] = [];
  let modelCalls = 0;
  const runner: Runner = async (cmd) => {
    cmds.push(cmd);
    if (cmd[2] === "list") return { code: 0, stdout: JSON.stringify(o.prs ?? []), stderr: "" };
    if (cmd[2] === "diff") return { code: 0, stdout: o.diff ?? "diff --git a/a b/a\n+x", stderr: "" };
    if (cmd[2] === "review" && o.failApprove)
      return { code: 1, stdout: "", stderr: "Can not approve your own pull request" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const reviewer: ReviewerPort = {
    review: async () => (
      modelCalls++,
      o.reviewFails
        ? Promise.reject(new Error("model down"))
        : { summary: "sum", findings: (o.findings ?? []) as never }
    ),
  };
  const notifier: Notifier = {
    send: async (t) => {
      sent.push(t);
      return o.notifyFails ? { ok: false, error: "zalo down" } : { ok: true };
    },
  };
  const deps = {
    profile: {
      ...cfg({ ...(o.repos ? { repos: o.repos } : {}), ...o.reviewer }),
      ...(o.access ? { access: o.access } : {}),
    },
    store,
    runner,
    reviewer,
    notifier,
    visual: { setState: () => {} },
    now: () => 1,
    log: (m: string) => void logs.push(m),
  };
  return { deps, logs, cmds, sent, store, calls: () => modelCalls };
}
const has = (cmds: string[][], ...parts: string[]) => cmds.some((c) => parts.every((p) => c.includes(p)));

test("a new MR is reviewed once: comment with verdict, approve when clean, no merge by default", async () => {
  const r = rig({ prs: [pr(7)], findings: [f("low")] });
  await runReviewTick(r.deps);
  expect(has(r.cmds, "comment", "7")).toBe(true);
  expect(has(r.cmds, "review", "--approve")).toBe(true);
  expect(r.cmds.some((c) => c[2] === "merge")).toBe(false);
  expect(r.sent.some((s) => s.includes("o/web") || s.includes("web"))).toBe(true);
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(1); // same head: no second model call
});

test("a new commit on the same MR is reviewed again", async () => {
  const r = rig({ prs: [pr(7)] });
  await runReviewTick(r.deps);
  r.deps.runner = (async (cmd: string[]) => (
    r.cmds.push(cmd),
    cmd[2] === "list"
      ? { code: 0, stdout: JSON.stringify([pr(7, { headRefOid: "newsha" })]), stderr: "" }
      : { code: 0, stdout: "d", stderr: "" }
  )) as Runner;
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(2);
});

test("medium or worse blocks: comment only, never approve, never merge", async () => {
  const r = rig({ prs: [pr(7)], findings: [f("medium")], reviewer: { autoMerge: "squash" } });
  await runReviewTick(r.deps);
  expect(has(r.cmds, "comment")).toBe(true);
  expect(has(r.cmds, "--approve")).toBe(false);
  expect(r.cmds.some((c) => c[2] === "merge")).toBe(false);
});

test("drafts and skip-labelled MRs are ignored", async () => {
  const r = rig({
    prs: [
      pr(1, { isDraft: true }),
      pr(2, { labels: [{ name: "wip" }] }),
      pr(3, { labels: [{ name: "human-review" }] }),
    ],
  });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(0);
});

test("auto-merge is opt-in, squash only, into the integration branch only, never promotion MRs, never with conflicts", async () => {
  const on = { autoMerge: "squash" };
  const ok = rig({ prs: [pr(7)], reviewer: on });
  await runReviewTick(ok.deps);
  expect(has(ok.cmds, "merge", "7", "--squash")).toBe(true);

  for (const over of [
    { baseRefName: "main" },
    { headRefName: "develop", baseRefName: "staging" },
    { mergeable: "CONFLICTING" },
    { labels: [{ name: "no-auto-merge" }] },
  ]) {
    const r = rig({ prs: [pr(8, over)], reviewer: on });
    await runReviewTick(r.deps);
    expect(r.cmds.some((c) => c[2] === "merge")).toBe(false);
  }
});

test("approving your own MR fails on GitHub: the comment still stands and nothing throws", async () => {
  const r = rig({ prs: [pr(7)], failApprove: true });
  await expect(runReviewTick(r.deps)).resolves.toBeUndefined();
  expect(has(r.cmds, "comment")).toBe(true);
});

test("a failing model is retried on later ticks; after 3 failures no verdict is invented: the owner is alerted once", async () => {
  const r = rig({ prs: [pr(7)], reviewFails: true });
  await runReviewTick(r.deps);
  await runReviewTick(r.deps);
  expect(r.sent).toEqual([]);
  await runReviewTick(r.deps);
  expect(has(r.cmds, "comment")).toBe(false); // never a made-up verdict
  expect(has(r.cmds, "--approve")).toBe(false);
  expect(r.sent).toHaveLength(1);
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(3); // given up on this commit until a new one arrives
  expect(r.sent).toHaveLength(1);
});

test("a huge diff is still fully reviewed, chunk by chunk, with one combined verdict", async () => {
  const big = Array.from({ length: 6 }, (_, n) => `diff --git a/f${n} b/f${n}\n${"+x\n".repeat(400)}`).join(
    "",
  );
  const r = rig({ prs: [pr(7)], diff: big, reviewer: { chunkBytes: 2000 }, findings: [f("medium")] });
  await runReviewTick(r.deps);
  expect(r.calls()).toBeGreaterThan(1);
  expect(has(r.cmds, "comment", "7")).toBe(true);
  expect(has(r.cmds, "--approve")).toBe(false); // a medium finding in any chunk blocks the whole MR
});

test("reviewer guard: only reading, comments and reviews; merge only when auto-merge is on, squash, no --admin", () => {
  const g = (c: string[], autoMerge = false) => checkReviewerCommand(c, { autoMerge }).allow;
  expect(g(["gh", "pr", "list", "--repo", "o/r"])).toBe(true);
  expect(g(["gh", "pr", "diff", "1", "--repo", "o/r"])).toBe(true);
  expect(g(["gh", "pr", "comment", "1", "--body", "x"])).toBe(true);
  expect(g(["gh", "pr", "review", "1", "--approve"])).toBe(true);
  expect(g(["gh", "pr", "merge", "1", "--squash"])).toBe(false);
  expect(g(["gh", "pr", "merge", "1", "--squash"], true)).toBe(true);
  expect(g(["gh", "pr", "merge", "1", "--squash", "--admin"], true)).toBe(false);
  expect(g(["gh", "pr", "merge", "1", "--rebase"], true)).toBe(false);
  expect(g(["gh", "pr", "close", "1"], true)).toBe(false);
  expect(g(["git", "push", "origin", "develop"], true)).toBe(false);
  expect(g(["gh", "api", "-X", "DELETE", "repos/o/r"], true)).toBe(false);
});

test("scope: only the listed repos are reviewed, never every repo in the profile", async () => {
  const r = rig({ prs: [pr(1)] });
  r.deps.profile = ProfileSchema.parse({
    ...r.deps.profile,
    vcs: { ...r.deps.profile.vcs, repos: ["o/web", "o/other"] },
    reviewer: { ...r.deps.profile.reviewer, repos: ["o/web"] },
  });
  await runReviewTick(r.deps);
  const listed = r.cmds.filter((c) => c[2] === "list").map((c) => c[c.indexOf("--repo") + 1]);
  expect(listed).toEqual(["o/web"]);
});

test("scope: by default only the crew's own MRs (bot/* branches) are reviewed", async () => {
  const r = rig({
    prs: [pr(1, { headRefName: "feature/human" }), pr(2, { headRefName: "bot/2-x" })],
    reviewer: { only: "crew" },
  });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(1);
  expect(has(r.cmds, "comment", "2")).toBe(true);
  expect(has(r.cmds, "comment", "1")).toBe(false);
});

test("scope: MRs created before the 'since' moment (the existing backlog) are never touched", async () => {
  const r = rig({
    prs: [pr(1, { createdAt: "2026-01-01T00:00:00Z" }), pr(2, { createdAt: "2026-07-01T00:00:00Z" })],
    reviewer: { since: "2026-06-01T00:00:00Z" },
  });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(1);
  expect(has(r.cmds, "comment", "2")).toBe(true);
});

test("limits: at most maxPerTick reviews per pass and maxPerDay per day", async () => {
  const prs = [1, 2, 3, 4, 5].map((n) => pr(n));
  const a = rig({ prs, reviewer: { maxPerTick: 2, maxPerDay: 3 } });
  await runReviewTick(a.deps);
  expect(a.calls()).toBe(2);
  await runReviewTick(a.deps);
  expect(a.calls()).toBe(3); // the daily cap stops the rest
  await runReviewTick(a.deps);
  expect(a.calls()).toBe(3);
});

test("auto-merge only happens in repos listed in autoMergeRepos", async () => {
  const r = rig({ prs: [pr(7)] });
  r.deps.profile = ProfileSchema.parse({
    ...r.deps.profile,
    vcs: { ...r.deps.profile.vcs, repos: ["o/web", "o/other"] },
    reviewer: {
      ...r.deps.profile.reviewer,
      repos: ["o/web", "o/other"],
      autoMerge: "squash",
      autoMergeRepos: ["o/other"],
    },
  });
  await runReviewTick(r.deps);
  const merged = r.cmds.filter((c) => c[2] === "merge").map((c) => c[c.indexOf("--repo") + 1]);
  expect(merged).not.toContain("o/web");
});

test("scope crew: fork PRs and rows without the fork flag are not reviewed", async () => {
  const r = rig({
    prs: [pr(1, { isCrossRepository: true }), pr(2, { isCrossRepository: undefined }), pr(3)],
    reviewer: { only: "crew" },
  });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(1);
  expect(has(r.cmds, "comment", "3")).toBe(true);
  const list = r.cmds.find((c) => c[2] === "list") ?? [];
  expect(list[list.indexOf("--json") + 1]).toContain("isCrossRepository");
});

test("scope all: a fork PR is reviewed but never approved or merged", async () => {
  const r = rig({
    prs: [pr(1, { isCrossRepository: true }), pr(2, { isCrossRepository: undefined }), pr(3)],
    reviewer: { autoMerge: "squash", approve: true },
  });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(3);
  for (const n of ["1", "2"]) {
    expect(has(r.cmds, "comment", n)).toBe(true);
    expect(has(r.cmds, "--approve", n)).toBe(false);
    expect(has(r.cmds, "merge", n)).toBe(false);
  }
  expect(has(r.cmds, "--approve", "3")).toBe(true);
  expect(has(r.cmds, "merge", "3", "--squash")).toBe(true);
});

test("access: a read repo gets no comment; the owner hears once and the other repo is still reviewed", async () => {
  const r = rig({
    prs: [pr(7)],
    repos: ["o/web", "o/api"],
    access: { "o/web": "read", "o/api": "comment" },
  });
  await runReviewTick(r.deps);
  const commented = r.cmds
    .filter((c) => c[1] === "pr" && c[2] === "comment")
    .map((c) => c[c.indexOf("--repo") + 1]);
  expect(commented).toEqual(["o/api"]);
  expect(r.store.eventsBetween(0, Number.MAX_SAFE_INTEGER).some((e) => e.kind === "guard_denied")).toBe(true);
  expect(r.sent.filter((t) => t.includes("o/web")).length).toBe(1);
  const calls = r.calls();
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(calls); // handled commits are not reviewed again
  expect(r.sent.filter((t) => t.includes("o/web")).length).toBe(1);
});

test("access: every PR of a refused repo is handled, one message each at most", async () => {
  const r = rig({ prs: [pr(7), pr(8)], repos: ["o/web"], access: { "o/web": "read" } });
  await runReviewTick(r.deps);
  expect(r.cmds.some((c) => c[2] === "comment")).toBe(false);
  expect(r.sent.length).toBe(2);
  await runReviewTick(r.deps);
  expect(r.sent.length).toBe(2);
});

test("access: a refusal notice that cannot be sent is logged", async () => {
  const r = rig({ prs: [pr(7)], access: { "o/web": "read" }, notifyFails: true });
  await runReviewTick(r.deps);
  expect(r.logs.some((l) => l.includes("zalo down"))).toBe(true);
});

test("access: a refused merge is reported to the owner", async () => {
  const r = rig({ prs: [pr(7)], reviewer: { autoMerge: "squash" }, access: { "o/web": "comment" } });
  await runReviewTick(r.deps);
  expect(r.cmds.some((c) => c[2] === "merge")).toBe(false);
  expect(r.sent.some((t) => t.includes("Not allowed to merge"))).toBe(true);
});
