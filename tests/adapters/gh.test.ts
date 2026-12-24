import { expect, test } from "bun:test";
import { AdapterUnavailable, GithubTracker } from "../../src/adapters/tracker/github";
import { GithubVcs } from "../../src/adapters/vcs/github";
import type { Runner } from "../../src/util/exec";

const ok =
  (stdout: unknown): Runner =>
  async () => ({ code: 0, stdout: JSON.stringify(stdout), stderr: "" });
const fail: Runner = async () => ({ code: 1, stdout: "", stderr: "gh: not logged in" });

test("tracker.listOpen maps gh JSON to Item", async () => {
  const t = new GithubTracker(
    ok([{ number: 7, title: "T", url: "u", labels: [{ name: "P1" }], updatedAt: "2026-12-01T00:00:00Z" }]),
    { repo: "o/r" },
  );
  expect(await t.listOpen()).toEqual([
    { id: "o/r#7", title: "T", url: "u", labels: ["P1"], updatedAt: "2026-12-01T00:00:00Z" },
  ]);
});

test("tracker.listClosedSince filters by closedAt >= iso", async () => {
  const rows = [
    { number: 1, title: "old", url: "u1", labels: [], updatedAt: "x", closedAt: "2026-12-10T00:00:00Z" },
    { number: 2, title: "new", url: "u2", labels: [], updatedAt: "x", closedAt: "2026-12-12T08:00:00Z" },
  ];
  const t = new GithubTracker(ok(rows), { repo: "o/r" });
  expect((await t.listClosedSince("2026-12-12T00:00:00Z")).map((i) => i.id)).toEqual(["o/r#2"]);
});

test("vcs.listMergedSince spans repos and filters by mergedAt", async () => {
  const calls: string[][] = [];
  const runner: Runner = async (cmd) => {
    calls.push(cmd);
    const repo = cmd[cmd.indexOf("--repo") + 1];
    return {
      code: 0,
      stderr: "",
      stdout: JSON.stringify([
        {
          number: 1,
          title: `${repo} a`,
          url: "u",
          isDraft: false,
          mergedAt: "2026-12-12T09:00:00Z",
          state: "MERGED",
        },
        {
          number: 2,
          title: `${repo} b`,
          url: "u",
          isDraft: false,
          mergedAt: "2026-12-01T09:00:00Z",
          state: "MERGED",
        },
      ]),
    };
  };
  const v = new GithubVcs(runner, { repos: ["o/a", "o/b"] });
  const prs = await v.listMergedSince("2026-12-12T00:00:00Z");
  expect(prs.map((p) => `${p.repo}#${p.number}`)).toEqual(["o/a#1", "o/b#1"]);
  expect(prs.every((p) => p.state === "merged")).toBe(true);
  expect(calls).toHaveLength(2);
});

test("non-zero exit throws AdapterUnavailable without secrets", async () => {
  await expect(new GithubTracker(fail, { repo: "o/r" }).listOpen()).rejects.toBeInstanceOf(
    AdapterUnavailable,
  );
  await expect(new GithubVcs(fail, { repos: ["o/r"] }).listOpenPrs()).rejects.toBeInstanceOf(
    AdapterUnavailable,
  );
});

test("closed/merged queries filter server-side by date and never rely on the newest-100 window", async () => {
  const seen: string[][] = [];
  const rec: Runner = async (cmd) => {
    seen.push(cmd);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  await new GithubTracker(rec, { repo: "o/r" }).listClosedSince("2026-12-12T05:00:00Z");
  await new GithubVcs(rec, { repos: ["o/a"] }).listMergedSince("2026-12-12T05:00:00Z");
  expect(seen[0]).toContain("closed:>=2026-12-12");
  expect(seen[0]?.[seen[0].indexOf("--search") - 0]).toBe("--search");
  expect(seen[1]).toContain("merged:>=2026-12-12");
});

test("open lists ask for up to 300 items, not gh's default window of 30 or the old 100", async () => {
  const seen: string[][] = [];
  const rec: Runner = async (cmd) => {
    seen.push(cmd);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  await new GithubTracker(rec, { repo: "o/r" }).listOpen();
  await new GithubVcs(rec, { repos: ["o/a"] }).listOpenPrs();
  for (const c of seen) expect(c[c.indexOf("--limit") + 1]).toBe("300");
});

test("every gh call carries a timeout so a hung gh cannot block the daemon", async () => {
  const opts: (number | undefined)[] = [];
  const rec: Runner = async (_cmd, o) => {
    opts.push(o?.timeoutMs);
    return { code: 0, stdout: "[]", stderr: "" };
  };
  await new GithubTracker(rec, { repo: "o/r" }).listOpen();
  await new GithubVcs(rec, { repos: ["o/a"] }).listOpenPrs();
  expect(opts.every((t) => typeof t === "number" && t > 0 && t <= 120_000)).toBe(true);
});

test("tracker.get reads one ticket with its text; a missing one is undefined, a failure is an error", async () => {
  const row = { number: 7, title: "T", url: "u", labels: [], updatedAt: "x", body: "words", state: "OPEN" };
  const cmds: string[][] = [];
  const t = new GithubTracker(
    async (cmd) => {
      cmds.push(cmd);
      return { code: 0, stdout: JSON.stringify(row), stderr: "" };
    },
    { repo: "o/r" },
  );
  expect(await t.get(7)).toMatchObject({ id: "o/r#7", body: "words", open: true });
  expect(cmds[0]?.slice(0, 6)).toEqual(["gh", "issue", "view", "7", "--repo", "o/r"]);
  expect((await new GithubTracker(ok({ ...row, state: "CLOSED" }), { repo: "o/r" }).get(7))?.open).toBe(
    false,
  );
  const gone: Runner = async () => ({
    code: 1,
    stdout: "",
    stderr: "GraphQL: Could not resolve to an issue or pull request with the number of 7.",
  });
  expect(await new GithubTracker(gone, { repo: "o/r" }).get(7)).toBeUndefined();
  const pr = ok({ ...row, url: "https://github.com/o/r/pull/7" });
  expect(await new GithubTracker(pr, { repo: "o/r" }).get(7)).toBeUndefined(); // gh shows PRs as issues too
  await expect(new GithubTracker(fail, { repo: "o/r" }).get(7)).rejects.toThrow(AdapterUnavailable);
});
