import { expect, test } from "bun:test";
import { GithubPrSource } from "../../src/adapters/vcs/prs";
import type { Runner } from "../../src/util/exec";

test("find maps gh's JSON (state, mergeable, last commit date) and uses only read calls", async () => {
  const seen: string[][] = [];
  const runner: Runner = async (cmd) => {
    seen.push(cmd);
    return {
      code: 0,
      stdout: JSON.stringify([
        {
          number: 9,
          state: "OPEN",
          mergeable: "CONFLICTING",
          isDraft: false,
          isCrossRepository: false,
          url: "u",
          commits: [{ committedDate: "2026-01-01T00:00:00Z" }, { committedDate: "2026-01-03T00:00:00Z" }],
        },
      ]),
      stderr: "",
    };
  };
  const p = await new GithubPrSource(runner).find("o/web", "bot/x");
  expect(p).toEqual({
    number: 9,
    state: "open",
    mergeable: "CONFLICTING",
    isDraft: false,
    url: "u",
    headCommittedAt: "2026-01-03T00:00:00Z",
  });
  expect(seen[0]).toContain("--head");
  expect(seen[0]?.[2]).toBe("list");
});

test("find returns undefined when there is no MR, and throws when gh fails", async () => {
  expect(
    await new GithubPrSource(async () => ({ code: 0, stdout: "[]", stderr: "" })).find("o/web", "bot/x"),
  ).toBeUndefined();
  await expect(
    new GithubPrSource(async () => ({ code: 1, stdout: "", stderr: "boom" })).find("o/web", "bot/x"),
  ).rejects.toThrow();
});

test("comments returns body and createdAt of PR comments", async () => {
  const runner: Runner = async () => ({
    code: 0,
    stdout: JSON.stringify({ comments: [{ body: "hi", createdAt: "t", author: { login: "bob" } }] }),
    stderr: "",
  });
  expect(await new GithubPrSource(runner).comments("o/web", 9)).toEqual([
    { body: "hi", createdAt: "t", author: "bob" },
  ]);
});

test("viewer asks gh once, caches the login, and throws when gh fails or prints nothing", async () => {
  const seen: string[][] = [];
  const ok: Runner = async (cmd) => {
    seen.push(cmd);
    return { code: 0, stdout: "crew\n", stderr: "" };
  };
  const src = new GithubPrSource(ok);
  expect(await src.viewer()).toBe("crew");
  expect(await src.viewer()).toBe("crew");
  expect(seen).toEqual([["gh", "api", "user", "--jq", ".login"]]);
  await expect(
    new GithubPrSource(async () => ({ code: 1, stdout: "", stderr: "no" })).viewer(),
  ).rejects.toThrow();
  await expect(
    new GithubPrSource(async () => ({ code: 0, stdout: "\n", stderr: "" })).viewer(),
  ).rejects.toThrow();
});

test("find skips fork PRs that reuse the branch name, and treats a missing flag as a fork", async () => {
  const row = (number: number, extra: Record<string, unknown>) => ({
    number,
    state: "OPEN",
    isDraft: false,
    url: `u${number}`,
    ...extra,
  });
  const seen: string[][] = [];
  const mk =
    (rows: unknown[]): Runner =>
    async (cmd) => {
      seen.push(cmd);
      return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
    };
  const first = await new GithubPrSource(
    mk([row(1, { isCrossRepository: true }), row(2, {}), row(3, { isCrossRepository: false })]),
  ).find("o/web", "bot/x");
  expect(first?.number).toBe(3);
  expect(
    await new GithubPrSource(mk([row(1, { isCrossRepository: true }), row(2, {})])).find("o/web", "bot/x"),
  ).toBeUndefined();
  const cmd = seen[0] ?? [];
  expect(cmd[cmd.indexOf("--json") + 1]).toContain("isCrossRepository");
  expect(cmd[cmd.indexOf("--limit") + 1]).toBe("30");
});
