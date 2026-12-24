import { expect, test } from "bun:test";
import {
  AccessDenied,
  atLeast,
  checkAccess,
  ghNeed,
  levelOf,
  normalizeRepo,
  withAccess,
} from "../../src/core/access";
import { tokenize } from "../../src/core/guard";
import type { Runner } from "../../src/util/exec";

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

const table = { "o/app": "write", "o/tickets": "comment", "o/api": "read" } as const;
const urls =
  (...u: string[]): Runner =>
  async (cmd) =>
    cmd.includes("get-url")
      ? { code: 0, stdout: `${u.join("\n")}\n`, stderr: "" }
      : { code: 0, stdout: "", stderr: "" };
const allowed = async (c: string | string[], runner = urls("git@github.com:o/app.git")) =>
  (await checkAccess(c, { table, runner, cwd: "/wt" })).allow;

test("each level allows exactly its own writes; unlisted repos are read only", async () => {
  const cases: [string, boolean, boolean, boolean][] = [
    // command, write repo, comment repo, read repo
    ["gh pr view 1 --repo R", true, true, true],
    ["gh pr comment 1 --repo R --body x", true, true, false],
    ["gh issue edit 1 --repo R --add-label x", true, true, false],
    ["gh api repos/R/issues/1/comments -f body=x", true, true, false],
    ["gh pr create --repo R --base develop", true, false, false],
    ["gh pr merge 1 --repo R --squash", true, false, false],
  ];
  for (const [c, w, m, r] of cases) {
    expect(await allowed(c.replace("R", "o/app"))).toBe(w);
    expect(await allowed(c.replace("R", "o/tickets"))).toBe(m);
    expect(await allowed(c.replace("R", "o/api"))).toBe(r);
    expect(await allowed(c.replace("R", "o/unlisted"))).toBe(r);
  }
});

test("an unknown target is refused, and one bad repo or segment refuses the whole command", async () => {
  expect(await allowed("gh pr comment 1 --body x")).toBe(false);
  expect(await allowed("gh pr comment https://github.com/o/api/pull/3 --repo o/app")).toBe(false);
  expect(await allowed("bash -c 'bun test && gh pr comment 1 --repo o/api'")).toBe(false);
  expect(await allowed("bun test")).toBe(true);
});

test("git push is judged on the real push URLs", async () => {
  const push = "git push --no-recurse-submodules -u origin bot/1-x";
  for (const u of ["git@github.com:o/app.git", "https://github.com/O/App", "git@github-work:o/app.git"])
    expect(await allowed(push, urls(u))).toBe(true);
  expect(await allowed(push, urls("git@github.com:o/api.git"))).toBe(false);
  expect(await allowed(push, urls("git@github.com:o/app.git", "git@github.com:o/api.git"))).toBe(false);
  expect(await allowed(push, urls("https://gitlab.com/o/app.git"))).toBe(false);
  expect(await allowed("git push --no-recurse-submodules https://github.com/o/api.git bot/1-x")).toBe(false);
  expect(
    await allowed("git push --no-recurse-submodules -o origin https://github.com/o/api.git bot/1-x"),
  ).toBe(false);
  expect(await allowed("git push")).toBe(false); // no remote named
  expect(await allowed(push, async () => ({ code: 2, stdout: "", stderr: "no such remote" }))).toBe(false);
  expect(await allowed(push, async () => ({ code: 0, stdout: "", stderr: "" }))).toBe(false); // prints nothing
  expect(await allowed("git push --no-recurse-submodules --repo=o/app bot/1-x")).toBe(false);
});

test("the push URL is resolved in the same place the push would run", async () => {
  const seen: [string[], string | undefined][] = [];
  const runner: Runner = async (cmd, o) => {
    seen.push([cmd, o?.cwd]);
    return { code: 0, stdout: "git@github.com:o/app.git\n", stderr: "" };
  };
  await checkAccess("git -C /code/app push --no-recurse-submodules origin bot/1-x", {
    table,
    runner,
    cwd: "/wt",
  });
  expect(seen).toEqual([
    [["git", "-C", "/code/app", "remote", "get-url", "--push", "--all", "origin"], "/wt"],
  ]);
});

test("withAccess never runs a refused command, reports it, and passes options through", async () => {
  const ran: string[][] = [];
  const denied: string[] = [];
  const run = withAccess(
    async (c, o) => {
      ran.push(c);
      return { code: 0, stdout: o?.cwd ?? "", stderr: "" };
    },
    { table, onDenied: (_c, v) => denied.push(v.rule) },
  );
  const err = await run(["gh", "pr", "comment", "3", "--repo", "o/api", "--body", "x"]).catch((e) => e);
  expect(err).toBeInstanceOf(AccessDenied);
  expect(err.message).toMatch(/^guard blocked \(repo-access\): o\/api is "read"; this needs "comment"/);
  expect(ran).toEqual([]);
  expect(denied).toEqual(["repo-access"]);
  expect((await run(["bun", "test"], { cwd: "/wt" })).stdout).toBe("/wt");
});

// ---- fix round 1: rulings R7-R10 ----
const perRepo: Runner = async (cmd) => {
  if (!cmd.includes("get-url")) return { code: 0, stdout: "", stderr: "" };
  const dir = cmd[cmd.indexOf("-C") + 1];
  return {
    code: 0,
    stdout: dir === "/api" ? "git@github.com:o/api.git\n" : "git@github.com:o/app.git\n",
    stderr: "",
  };
};
const API = "https://github.com/o/api.git";

test("r1 R7: a write is accepted only as a direct gh or git command", async () => {
  for (const c of [
    "cd /api && git push --no-recurse-submodules origin bot/1-x",
    "GIT_DIR=/api/.git git push --no-recurse-submodules origin bot/1-x",
    "env GIT_DIR=/api/.git git push --no-recurse-submodules origin bot/1-x",
    ["env", "GIT_DIR=/api/.git", "git", "push", "--no-recurse-submodules", "origin", "bot/1-x"],
    "env -C /api git push --no-recurse-submodules origin bot/1-x",
    `git remote set-url --push origin ${API} && git push --no-recurse-submodules origin bot/1-x`,
    "GH_HOST=x gh pr comment 1 --repo o/app --body y",
    "echo '--repo o/api' | xargs gh pr merge 3 --repo o/app",
    "sudo -u me gh pr merge 3 --repo o/app",
  ])
    expect(await allowed(c)).toBe(false);
  for (const c of [
    "git push --no-recurse-submodules -u origin bot/1-x",
    "git -C /code/app push --no-recurse-submodules origin bot/1-x",
    ["git", "push", "--no-recurse-submodules", "-u", "origin", "bot/1-x"],
    ["git", "-C", "/code/app", "push", "--no-recurse-submodules", "origin", "bot/1-x"],
    "cd /api && git status",
    "bun test && gh pr view 1 --repo o/api",
    "env CI=1 bun test",
  ])
    expect(await allowed(c)).toBe(true);
});

test("r1 R8: a push has one strict shape", async () => {
  for (const c of [
    "git push --no-recurse-submodules o/app bot/1-x",
    `git -c url.${API}.pushInsteadOf=https://github.com/o/app.git push --no-recurse-submodules https://github.com/o/app.git bot/1-x`,
    "git push --no-recurse-submodules https://github.com/o/app.git bot/1-x",
    `git push --no-recurse-submodules -fo origin ${API} bot/1-x`,
    `git push --no-recurse-submodules --push-opt origin ${API} bot/1-x`,
    `git push --no-recurse-submodules --receive-pac origin ${API} bot/1-x`,
    "git --config-env remote.origin.pushurl=X push --no-recurse-submodules origin bot/1-x",
    `git --attr-source HEAD push --no-recurse-submodules ${API} bot/1-x`,
    `git -c alias.p=push p --no-recurse-submodules ${API} bot/1-x`,
    `git send-pack ${API} bot/1-x`,
    "git push --no-recurse-submodules --recurse-submodules=on-demand origin bot/1-x",
    "git --git-dir=/api/.git push --no-recurse-submodules origin bot/1-x",
  ])
    expect(await allowed(c, perRepo)).toBe(false);
  expect(await allowed("git -C /api push --no-recurse-submodules origin bot/1-x", perRepo)).toBe(false);
  expect(await allowed("git -C /code/app push --no-recurse-submodules origin bot/1-x", perRepo)).toBe(true);
  expect(
    await allowed("git push --no-recurse-submodules origin bot/1-x", urls("git@github.com:o/tickets.git")),
  ).toBe(false); // comment repo
  const bad: Runner = async () => ({ code: 1, stdout: "git@github.com:o/app.git\n", stderr: "" });
  expect(await allowed("git push --no-recurse-submodules origin bot/1-x", bad)).toBe(false);
});

test("r1 R9: reasons never contain a URL or a credential", async () => {
  for (const u of [
    "https://x-access-token:SECRET123@github.com/o/api.git",
    "https://x-access-token:SECRET123@gitlab.com/o/api.git",
    "git@github.com:o/api.git",
  ]) {
    const denied: string[] = [];
    const run = withAccess(async () => ({ code: 0, stdout: `${u}\n`, stderr: "" }), {
      table,
      onDenied: (_c, v) => denied.push(v.reason),
    });
    const err = await run(["git", "push", "--no-recurse-submodules", "origin", "bot/1-x"]).catch((e) => e);
    expect(err).toBeInstanceOf(AccessDenied);
    for (const text of [err.message, ...denied]) {
      expect(text).not.toContain("SECRET123");
      expect(text).not.toContain("x-access-token");
      expect(text).not.toContain("://");
      expect(text).not.toContain("@");
    }
  }
});

test("r1: unjudgeable lines are refused and withAccess passes cwd to the push check", async () => {
  expect(await allowed("echo $(gh pr merge 3 --repo o/app)")).toBe(false);
  const seen: (string | undefined)[] = [];
  const run = withAccess(
    async (cmd, o) => {
      seen.push(o?.cwd);
      return { code: 0, stdout: cmd.includes("get-url") ? "git@github.com:o/app.git\n" : "", stderr: "" };
    },
    { table },
  );
  await run(["git", "push", "--no-recurse-submodules", "origin", "bot/1-x"], { cwd: "/wt" });
  expect(seen).toEqual(["/wt", "/wt"]);
});

test("R11: common GitHub remotes are recognised, look-alikes are not", async () => {
  const good = [
    "https://user@github.com/o/app.git",
    "https://x-access-token:SECRET@github.com/o/app.git",
    "ssh://git@ssh.github.com:443/o/app.git",
    "ssh://git@github.com:22/o/app.git",
    "git@github.com-work:o/app.git",
    "ssh://git@github.com-work/o/app.git",
    "git@github.com-my_work-2:o/app.git",
  ];
  const bad = [
    "git@github.com-evil.example:o/app.git",
    "https://github.com-work/o/app.git",
    "https://github.com@evil.example/o/app.git",
    "https://github.com.evil.example/o/app.git",
    "https://ghe.example.com/o/app.git",
    "git@ghe.example.com:o/app.git",
    "https://ssh.github.com/o/app.git",
  ];
  for (const u of good) {
    expect(normalizeRepo(u)).toBe("o/app");
    expect(await allowed("git push --no-recurse-submodules origin bot/1-x", urls(u))).toBe(true);
  }
  for (const u of bad) {
    expect(normalizeRepo(u)).toBeUndefined();
    expect(await allowed("git push --no-recurse-submodules origin bot/1-x", urls(u))).toBe(false);
  }
  const run = withAccess(
    async () => ({ code: 0, stdout: "https://x-access-token:SECRET123@github.com/o/api.git\n", stderr: "" }),
    { table },
  );
  const err = await run(["git", "push", "--no-recurse-submodules", "origin", "bot/1-x"]).catch((e) => e);
  expect(err.message).toContain('o/api is "read"');
  expect(err.message).not.toContain("SECRET123");
});

test("F2: a write behind a launcher or an indirect git push is refused, even for a write repo", async () => {
  for (const repo of ["o/api", "o/app"])
    for (const c of [
      `rtk gh pr comment 1 --repo ${repo} --body hi`,
      `rtk gh -R ${repo} pr comment 1 --body hi`,
      `rtk gh -R${repo} pr comment 1 --body hi`,
      `rtk gh --repo ${repo} pr comment 1 --body hi`,
      `rtk gh --repo=${repo} pr comment 1 --body hi`,
      `caffeinate -i gh pr comment 1 --repo ${repo} --body hi`,
      `setsid gh pr comment 1 --repo ${repo} --body hi`,
      `npx gh pr comment 1 --repo ${repo} --body hi`,
      `find . -exec gh pr comment 1 --repo ${repo} --body hi ';'`,
      ["find", ".", "-exec", "gh", "pr", "comment", "1", "--repo", repo, "--body", "hi", ";"],
      `GH pr comment 1 --repo ${repo} --body hi`,
    ])
      expect(await allowed(c)).toBe(false);
  for (const c of [
    "rtk git push --no-recurse-submodules origin bot/1-x",
    `git subtree push --prefix x ${API} bot/1-x`,
    "git lfs push origin bot/1-x",
    "git submodule foreach 'git push origin x'",
    "git rebase --exec 'git push origin x' main",
    "git rebase -x 'git push origin x' main",
  ])
    expect(await allowed(c)).toBe(false);
  for (const c of [
    "rtk gh pr view 1 --repo o/api",
    "which gh",
    "command -v gh",
    ["echo", "gh is great"],
    ["git", "commit", "-m", "run gh pr merge"],
    ["gh", "pr", "comment", "1", "--repo", "o/app", "--body", "rtk gh pr merge 1 --repo o/api; git push"],
  ])
    expect(await allowed(c)).toBe(true);
});

test("F3: a push without --no-recurse-submodules is refused and the reason names the flag", async () => {
  const runner = urls("git@github.com:o/app.git");
  for (const c of ["git push -u origin bot/1-x", "git -C /code/app push origin bot/1-x"]) {
    const v = await checkAccess(c, { table, runner });
    expect(v.allow ? "" : v.reason).toContain("--no-recurse-submodules");
  }
  expect(
    await allowed("git push --no-recurse-submodules --recurse-submodules=on-demand origin bot/1-x", runner),
  ).toBe(false);
});

test("F4: a user is optional in the SSH short form, and :443 is fine over https", () => {
  for (const s of [
    "work:o/app.git",
    "github.com:o/app.git",
    "https://github.com:443/o/app.git",
    "https://user:tok@github.com:443/o/app.git",
  ])
    expect(normalizeRepo(s)).toBe("o/app");
  for (const s of [
    "git://github.com/o/app.git",
    "C:/o/app",
    "c:o/app",
    "C:\\o\\app",
    "../o/app",
    "./x:o/app",
    "/srv/o/app",
    "file:///o/app",
    "gitlab.com:o/app.git",
    "github.com:443/o/app.git",
    "https://github.com:8443/o/app.git",
    "https://evil.example/x@github.com/o/app",
    "https://evil.example?x@github.com/o/app",
    "https://evil.example#x@github.com/o/app",
  ])
    expect(normalizeRepo(s)).toBeUndefined();
});

test("F6: a refused push flag shows only its name", async () => {
  for (const f of ["--push-option=TOKEN123", "-oTOKEN123", "--x=https://u:TOKEN123@h/x"]) {
    const v = await checkAccess(["git", "push", f, "origin", "bot/1-x"], { table, runner: perRepo });
    const reason = v.allow ? "ALLOWED" : v.reason;
    expect(reason).toContain("is not accepted");
    expect(reason).not.toContain("TOKEN");
    expect(reason).not.toContain("=");
  }
});
