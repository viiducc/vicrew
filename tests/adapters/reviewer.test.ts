import { expect, test } from "bun:test";
import type { Notifier } from "../../src/adapters/notify/types";
import { classifyReview } from "../../src/adapters/review/classify";
import { decideVerdict, parseFindings, renderReviewComment } from "../../src/adapters/review/findings";
import { checkReviewerCommand, type ReviewerPort, runReviewTick } from "../../src/adapters/review/reviewer";
import { ProfileSchema } from "../../src/core/config";
import { Store } from "../../src/core/state";
import type { Runner } from "../../src/util/exec";

const f = (severity: string) =>
  ({ severity, file: "a.ts", line: 3, message: `${severity} problem` }) as never;

test("decideVerdict: approve only when nothing reaches the block threshold", () => {
  const d = (findings: unknown[], o: Record<string, unknown> = {}) =>
    decideVerdict(
      findings as never,
      { blockOn: "medium", mergeable: "MERGEABLE", truncated: false, ...o } as never,
    );
  expect(d([]).verdict).toBe("pass");
  expect(d([f("low"), f("info")]).verdict).toBe("pass");
  expect(d([f("low"), f("medium")]).verdict).toBe("blocked");
  expect(d([f("critical")]).verdict).toBe("blocked");
  expect(d([f("medium")], { blockOn: "high" }).verdict).toBe("pass");
  expect(d([], { mergeable: "CONFLICTING" }).verdict).toBe("needs-human");
  expect(d([], { truncated: true }).verdict).toBe("needs-human");
  expect(d([f("high")], { truncated: true }).verdict).toBe("blocked");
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
    for (const verdict of ["pass", "blocked", "needs-human"] as const) {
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
    vcs: { type: "github", repos: ["o/web"], integrationBranch: "develop" },
    language: "en",
    reviewer: { enabled: true, ...reviewer },
  });

type Pr = Record<string, unknown>;
const pr = (n: number, over: Pr = {}): Pr => ({
  number: n,
  title: `t${n}`,
  url: `u${n}`,
  isDraft: false,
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
  } = {},
) {
  const store = new Store(":memory:");
  const cmds: string[][] = [];
  const sent: string[] = [];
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
  const notifier: Notifier = { send: async (t) => (sent.push(t), { ok: true }) };
  const deps = {
    profile: cfg(o.reviewer),
    store,
    runner,
    reviewer,
    notifier,
    visual: { setState: () => {} },
    now: () => 1,
    log: () => {},
  };
  return { deps, cmds, sent, store, calls: () => modelCalls };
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

test("a failing model is retried on later ticks, then the MR is handed to a human after 3 failures", async () => {
  const r = rig({ prs: [pr(7)], reviewFails: true });
  await runReviewTick(r.deps);
  await runReviewTick(r.deps);
  expect(has(r.cmds, "comment")).toBe(false);
  await runReviewTick(r.deps);
  expect(has(r.cmds, "comment", "7")).toBe(true);
  expect(r.calls()).toBe(3);
});

test("an oversized diff is not sent to the model: needs a human", async () => {
  const r = rig({ prs: [pr(7)], diff: "x".repeat(300_000), reviewer: { maxDiffBytes: 1000 } });
  await runReviewTick(r.deps);
  expect(r.calls()).toBe(0);
  expect(has(r.cmds, "comment")).toBe(true);
  expect(has(r.cmds, "--approve")).toBe(false);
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
