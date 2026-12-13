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
