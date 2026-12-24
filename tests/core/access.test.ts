import { expect, test } from "bun:test";
import { atLeast, ghNeed, levelOf, normalizeRepo } from "../../src/core/access";
import { tokenize } from "../../src/core/guard";

test("normalizeRepo understands names and GitHub URLs, ignoring case", () => {
  for (const s of [
    "O/App",
    "github.com/o/app",
    "https://github.com/o/app.git",
    "https://github.com/o/app/pull/3#issuecomment-1",
    "git@github.com:o/app.git",
    "git@github-work:o/app.git",
    "ssh://git@github.com/o/app.git",
  ])
    expect(normalizeRepo(s)).toBe("o/app");
  for (const s of [
    "",
    "app",
    "https://gitlab.com/o/app",
    "git@gitlab.com:o/app.git",
    "../x",
    "{owner}/{repo}",
  ])
    expect(normalizeRepo(s)).toBeUndefined();
});

test("levelOf: unlisted is read, case is ignored", () => {
  expect(levelOf({ "O/App": "write" }, "o/app")).toBe("write");
  expect(levelOf({}, "o/app")).toBe("read");
});

test("atLeast orders read < comment < write", () => {
  expect(atLeast("write", "comment")).toBe(true);
  expect(atLeast("comment", "comment")).toBe(true);
  expect(atLeast("read", "comment")).toBe(false);
  expect(atLeast("comment", "write")).toBe(false);
});

const need = (line: string) => ghNeed(tokenize(line));
test("ghNeed: level and target of each gh form", () => {
  expect(need("gh pr view 1").level).toBe("read");
  expect(need("gh issue list --repo o/a").level).toBe("read");
  expect(need("gh api repos/o/a/pulls").level).toBe("read");
  for (const s of ["pr comment 1", "pr review 1 --approve", "issue comment 1", "issue edit 1 --add-label x"])
    expect(need(`gh ${s} --repo o/a`)).toEqual({ level: "comment", repos: ["o/a"] });
  for (const s of ["pr create --base develop", "pr edit 1", "pr merge 1 --squash", "issue create"])
    expect(need(`gh ${s} -R o/a`)).toEqual({ level: "write", repos: ["o/a"] });
  expect(need("gh api repos/o/a/issues/5/comments -f body=hi")).toEqual({ level: "comment", repos: ["o/a"] });
  expect(need("gh api -XPATCH repos/o/a/issues/5")).toEqual({ level: "write", repos: ["o/a"] });
});

test("ghNeed: an unknown target is reported as unknown", () => {
  expect(need("gh pr comment 1 --body hi").repos).toEqual([]);
  expect(need("gh pr comment https://github.com/o/a/pull/1").repos).toEqual([]); // --repo is required
  expect(need("gh api graphql -f query=x")).toEqual({ level: "write", repos: [] });
  expect(need("gh api repos/{owner}/{repo}/issues/1/comments -f body=x").repos).toEqual([]);
  expect(need("gh something new")).toEqual({ level: "write", repos: [] });
});

test("ghNeed: every repo the command names counts, text values do not", () => {
  expect(need("gh pr comment https://github.com/o/api/pull/3 --repo o/app").repos.sort()).toEqual([
    "o/api",
    "o/app",
  ]);
  expect(need("gh pr comment 1 --repo o/app -R o/api").repos.sort()).toEqual(["o/api", "o/app"]);
  expect(
    ghNeed(["gh", "pr", "comment", "1", "--repo", "o/app", "--body", "https://github.com/o/api/pull/3"])
      .repos,
  ).toEqual(["o/app"]);
  expect(ghNeed(["gh", "pr", "comment", "1", "--body", "--repo=o/app"]).repos).toEqual([]);
});

test("ghNeed: attached and = forms, and a rejected --repo value", () => {
  expect(need("gh pr comment 1 -Ro/a").repos).toEqual(["o/a"]);
  expect(need("gh pr comment 1 --repo=o/a").repos).toEqual(["o/a"]);
  expect(need("gh pr comment 1 --repo o/a --repo https://gitlab.com/o/b").repos).toEqual([]);
  expect(need("gh pr comment 1 --repo").repos).toEqual([]);
});

test("fix r1: text cannot supply a --repo", () => {
  expect(need('gh pr comment 1 --body="hi --repo o/app now"').repos).toEqual([]);
  expect(need('gh pr comment 1 --body "say \\" --repo o/app \\" ok"').repos).toEqual([]);
  expect(need("gh pr create --base develop --reviewer --repo=o/app").repos).toEqual([]);
  expect(need("gh pr create --reviewer -R o/app").repos).toEqual([]);
  expect(need("gh pr review 1 --approve --repo o/app").repos).toEqual(["o/app"]);
  expect(need("gh pr merge 1 --squash --delete-branch -R o/app").repos).toEqual(["o/app"]);
  expect(tokenize('--body="a b"')).toEqual(["--body=a b"]);
});

test("fix r1: gh api targets", () => {
  expect(need("gh api -iXDELETE repos/o/r")).toEqual({ level: "write", repos: ["o/r"] });
  expect(need("gh api -p -XGET repos/o/r/labels -f name=x")).toEqual({ level: "write", repos: ["o/r"] });
  expect(need("gh api --preview --method=GET repos/o/r/labels -f name=x").level).toBe("write");
  expect(need("gh api -p repos/o/app repos/o/api/issues/5/comments -f body=x")).toEqual({
    level: "comment",
    repos: ["o/api"],
  }); // -p takes repos/o/app as its value
  expect(need("gh api repos/o/app/../api/issues/5/comments -f body=x").repos).toEqual([]);
  expect(need("gh api --hostname ghe.example.com repos/o/a/issues/1/comments -f body=x").repos).toEqual([]);
  expect(need("gh api --bogus repos/o/a")).toEqual({ level: "write", repos: [] });
});

test("fix r2: a flag that may take a value hides the target", () => {
  for (const s of [
    "gh pr create --base develop -r --repo=o/app",
    "gh issue create -a --repo=o/app",
    "gh issue create -m --repo=o/app",
    "gh pr close 1 --comment --repo=o/app",
    "gh pr close 1 -c --repo=o/app",
    "gh pr create --base develop --repo o/app -dR o/api",
    "gh pr review 1 --repo o/app -aR o/api",
    "gh pr create --base develop --repo o/app --milestone -b --repo=o/api",
  ])
    expect(need(s).repos).toEqual([]);
  expect(need("gh pr review 1 --repo o/a --approve").repos).toEqual(["o/a"]);
  expect(need("gh pr review 1 --approve --repo o/a").repos).toEqual(["o/a"]);
  expect(need("gh pr comment 1 -bRelease --repo o/a").repos).toEqual(["o/a"]);
});

test("fewer false refusals: -R inside a word is not a flag cluster", () => {
  expect(
    ghNeed([
      "gh",
      "pr",
      "comment",
      "https://github.com/o/webRepo/pull/3",
      "--repo",
      "o/webRepo",
      "--body",
      "x",
    ]).repos,
  ).toEqual(["o/webrepo"]);
  expect(ghNeed(["gh", "pr", "edit", "1", "--repo", "o/a", "--add-reviewer", "BobR"]).repos).toEqual(["o/a"]);
});
