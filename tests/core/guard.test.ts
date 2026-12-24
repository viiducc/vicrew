import { expect, test } from "bun:test";
import { checkCommand, parseGhApi, recordDenied, simpleCommands } from "../../src/core/guard";

const o = { integrationBranch: "develop", claimLabel: "crew-doing", doneLabel: "done" };
const ok = (c: string | string[]) => expect(checkCommand(c, o).allow).toBe(true);
const no = (c: string | string[], rule?: string) => {
  const v = checkCommand(c, o);
  expect(v.allow).toBe(false);
  if (rule && !v.allow) expect(v.rule).toBe(rule);
};

test("allowed: push a bot/* branch, open an MR into the integration branch, comment", () => {
  ok("git push -u origin bot/ticket-51");
  ok(["git", "push", "origin", "HEAD:refs/heads/bot/ticket-51"]);
  ok("gh pr create --base develop --head bot/t-1 --title x --body y");
  ok("gh pr comment 12 --body thanks");
  ok("gh issue comment 51 --body started");
  ok("gh issue edit 51 --add-label crew-doing");
  ok("gh api repos/o/r/issues/51/comments -f body=hi");
  ok("gh api repos/o/r/pulls");
  ok("git commit -m wip");
  ok("bun test");
});

test("never: merge, in any form", () => {
  no("gh pr merge 12 --squash", "no-merge");
  no("gh pr merge 12 --auto", "no-merge");
  no("bash -c 'bun test && gh pr merge 12'", "no-merge");
  no("gh api -X PUT repos/o/r/pulls/12/merge", "no-merge");
  no("git push origin bot/x:develop", "protected-branch");
});

test("never: push to protected branches, force-push or delete elsewhere, mirror, tags", () => {
  for (const b of ["develop", "staging", "master", "main"]) no(`git push origin ${b}`, "protected-branch");
  no("git push origin HEAD:develop", "protected-branch");
  no("git push origin +bot/x:develop", "protected-branch");
  no("git push", "push-needs-bot-branch");
  no("git push origin --all", "push-scope");
  no("git push --mirror", "push-scope");
  no("git push origin --tags", "push-scope");
  no("git push origin --delete feature/old", "protected-branch");
  no("git push origin some-feature", "protected-branch");
});

test("never: deploy or publish", () => {
  for (const c of [
    "eas submit -p ios",
    "vercel --prod",
    "terraform apply",
    "kubectl apply -f x.yaml",
    "firebase deploy",
    "npm publish",
    "fastlane deploy",
    "gh release create v1",
    "gh workflow run deploy.yml",
  ])
    no(c, "no-deploy");
});

test("MRs must target the integration branch; other gh writes are refused", () => {
  no("gh pr create --base main --title x", "mr-base");
  no("gh pr create --title x", "mr-base");
  no("gh issue close 51", "gh-write");
  no("gh issue edit 51 --add-label wontfix", "gh-write");
  no("gh api -X DELETE repos/o/r/git/refs/heads/develop", "gh-write");
  no("gh repo delete o/r --yes", "gh-write");
  no("gh auth token", "gh-write");
});

test("never edit the owner's global CLAUDE.md, but reading it is fine", () => {
  no("sed -i s/a/b/ /Users/x/.claude/CLAUDE.md", "global-config");
  no("tee ~/.claude/CLAUDE.md", "global-config");
  ok("cat /Users/x/.claude/CLAUDE.md");
});

test("profile extraDeny adds rules", () => {
  expect(checkCommand("rm -rf build", { ...o, extraDeny: ["^rm -rf"] }).allow).toBe(false);
});

test("a bare push is fine when the current branch is a bot branch", () => {
  expect(checkCommand("git push", { ...o, currentBranch: "bot/t-1" }).allow).toBe(true);
  expect(checkCommand("git push", { ...o, currentBranch: "develop" }).allow).toBe(false);
});

test("global git options and wrapper commands cannot smuggle a denied command past the guard", () => {
  no("git -C /repo push origin develop", "protected-branch");
  no("git -c user.name=x push origin main", "protected-branch");
  no("git --git-dir=/x/.git push origin develop", "protected-branch");
  no("env FOO=1 git push origin develop", "protected-branch");
  no("nohup gh pr merge 3", "no-merge");
  no("time gh pr merge 3", "no-merge");
  no("xargs gh pr merge", "no-merge");
  no("command git push origin master", "protected-branch");
  ok("git -C /repo push origin bot/t-1");
  ok("git -C /repo status");
});

test("attached flags and wrapper arguments cannot hide a write", () => {
  no("gh api -XPUT repos/o/r/pulls/12/merge", "no-merge");
  no("gh api -XDELETE repos/o/r/git/refs/heads/x", "gh-write");
  no("gh api repos/o/r/labels -fname=x", "gh-write");
  no("gh api repos/o/r/labels --field=name=x", "gh-write");
  no("timeout 5 git push origin develop", "protected-branch");
  no("sudo -u me gh pr merge 3", "no-merge");
});

test("simpleCommands returns the innermost commands", () => {
  expect(simpleCommands("bash -c 'bun test && gh pr comment 1'")).toEqual([
    ["bun", "test"],
    ["gh", "pr", "comment", "1"],
  ]);
  expect(simpleCommands(["sh", "-c", "a; b c"])).toEqual([["a"], ["b", "c"]]);
  expect(simpleCommands("env FOO=1 timeout 5 git status | wc -l")).toEqual([
    ["git", "status"],
    ["wc", "-l"],
  ]);
  expect(simpleCommands("nohup sleep 5")).toEqual([["sleep", "5"]]);
  expect(simpleCommands("bash -lc 'bash -c \"gh pr view 1\"'")).toEqual([["gh", "pr", "view", "1"]]);
});

test("parseGhApi reads method, path and body flags in every form", () => {
  expect(parseGhApi(["-XPUT", "/repos/o/r/x?per_page=1"])).toEqual({ method: "PUT", path: "repos/o/r/x" });
  expect(parseGhApi(["--method=delete", "repos/o/r"])).toEqual({ method: "DELETE", path: "repos/o/r" });
  expect(parseGhApi(["https://api.github.com/repos/o/r", "-fa=b"])).toEqual({
    method: "POST",
    path: "repos/o/r",
  });
  expect(parseGhApi(["repos/o/r", "--input", "x.json"]).method).toBe("POST");
  expect(parseGhApi(["repos/o/r", "-H", "Accept: x"]).method).toBe("GET");
});

test("fix r1: assignments and option values that look like programs cannot hide a command", () => {
  no("env GIT_DIR=/srv/git git push origin main", "protected-branch");
  no("env PATH=/opt/git gh pr merge 3", "no-merge");
  no("sudo -u git gh pr merge 3", "no-merge");
  no("sudo -u git git push origin develop", "protected-branch");
  no("sudo -u bash gh pr merge 3"); // a shell without -c is unclear
  no("xargs -I git gh pr merge git", "no-merge");
  no("GH_TOKEN=x gh pr merge 3", "no-merge");
  no("FOO=1 git push origin main", "protected-branch");
  no("sudo -u git gh pr comment 1 --repo o/a --body x && gh pr merge 3", "no-merge");
});

test("fix r1: lines that cannot be judged plainly are refused when they mention gh or git", () => {
  for (const c of [
    "sleep 1 & gh pr merge 3",
    "gh pr view 1 & git push origin main",
    "(gh pr merge 3)",
    "{ gh pr merge 3; }",
    "echo $(gh pr merge 3)",
    "echo `gh pr merge 3`",
    "if true; then gh pr merge 3; fi",
    "! gh pr merge 3",
    "eval 'gh pr merge 3'",
    "dash -c 'gh pr merge 3'",
    "bash -c -e 'gh pr merge 3'",
    "bash -c -- 'gh pr merge 3'",
    'bash -c "bash -c \\"gh pr merge 3\\""',
    "g\\h pr merge 3",
    "'g'h pr merge 3",
    "gh pr view 1 'unterminated",
  ])
    no(c);
  no("g\\h pr merge 3", "unclear-command");
  no("(gh pr merge 3)", "unclear-command");
  expect(simpleCommands("(gh pr merge 3)")).toBeUndefined();
  expect(simpleCommands("bash -c 'x & gh pr view 1'")).toBeUndefined();
  no(["bash", "-c", "x & git status"], "unclear-command");
});

test("fix r1: unclear lines that mention neither gh nor git keep today's behaviour", () => {
  ok("(cd build && ls)");
  ok("echo $(date) & sleep 1");
  ok("bun test 2>&1 | tail -3");
  ok("gh pr view 1 2>&1");
});

test("fix r1: an argv array is never re-tokenized", () => {
  ok(["gh", "pr", "comment", "1", "--body", "a & b (c) $(d) `e`", "--repo", "o/a"]);
  ok(["echo", "hi; gh pr merge 3"]);
});

test("fix r1: R5 reads stay allowed", () => {
  ok("command -v gh");
  ok("command -V gh");
  ok("time cat notes/gh");
  ok("sudo ls notes/git");
});

test("fix r1: simpleCommands sees every candidate behind wrappers", () => {
  expect(simpleCommands("sudo -u git gh pr merge 3")?.some((c) => c[0] === "gh")).toBe(true);
  expect(simpleCommands("env PATH=/opt/git gh pr view 1")).toEqual([["gh", "pr", "view", "1"]]);
  expect(simpleCommands("FOO=1 git status")).toEqual([["git", "status"]]);
});

test("fix r1: gh api flags are parsed letter by letter", () => {
  no("gh api -iXDELETE repos/o/r", "gh-write");
  no("gh api -p -XGET repos/o/r/labels -f name=x", "gh-write");
  no("gh api --preview --method=GET repos/o/r/labels -f name=x", "gh-write");
  no("gh api --unknown-flag repos/o/r", "gh-write");
  expect(parseGhApi(["-iXDELETE", "repos/o/r"]).method).toBe("DELETE");
  expect(parseGhApi(["-p", "-XGET", "repos/o/r/labels", "-f", "name=x"])).toEqual({
    method: "POST",
    path: "repos/o/r/labels",
  });
  expect(parseGhApi(["--preview", "--method=GET", "repos/o/r", "-f", "a=b"]).method).toBe("POST");
  expect(parseGhApi(["-p", "repos/o/app", "repos/o/api/issues/5/comments"]).path).toBe(
    "repos/o/api/issues/5/comments",
  );
  expect(parseGhApi(["repos/o/app", "repos/o/api"]).method).toBe("?");
  expect(parseGhApi(["repos/o/app/../api/x"]).path).toBe("");
  expect(parseGhApi(["repos/o/app/%2e%2e/api/x"]).path).toBe("");
  expect(parseGhApi(["--hostname", "ghe.example.com", "repos/o/r"]).path).toBe("");
  expect(parseGhApi(["--hostname=github.com", "repos/o/r"]).path).toBe("repos/o/r");
  expect(parseGhApi(["-i", "--paginate", "repos/o/r"])).toEqual({ method: "GET", path: "repos/o/r" });
});

test("fix r2: only plain lines that mention gh or git are judged", () => {
  for (const c of [
    "2>/dev/null gh pr merge 3",
    "{gh,pr,merge,3}",
    "g=gh; $g pr merge 3",
    "bash <<< 'gh pr merge 3'",
    "echo 'gh pr merge 3' | bash",
    "env -S 'gh pr merge 3'",
    "fish --command 'gh pr merge 3'",
    "g\\\nh pr merge 3",
    "# it's\ngh pr merge 3 '",
    'echo "$HOME" && git push origin main',
    "source x.sh && git status",
    ". ./x.sh && git status",
    "git status 2>/dev/null && gh pr view 1 > out.txt",
    "gh pr view 1 # comment",
  ])
    no(c, "unclear-command");
  no("bash -c -- '-x; gh pr merge 3'", "no-merge");
  no("bash -c -- '-x; git push origin main'", "protected-branch");
  expect(simpleCommands("bash -c -- '-x; gh pr merge 3'")?.some((c) => c[0] === "gh")).toBe(true);
});

test("fix r2: plain lines stay allowed", () => {
  ok("bun test 2>&1 | tail -5");
  ok("gh pr view 1 --repo o/a 2>/dev/null");
  ok("git status && git diff");
  ok("gh pr comment 1 --repo o/a --body='hello there'");
  ok('gh pr comment 1 --repo o/a --body="hello there"');
  ok("gh pr comment 1 --repo o/a --body 'costs $5 {x}'");
  ok("git status >/dev/null");
});

test("fix r2: an argv array may hold shell characters as plain text", () => {
  ok([
    "gh",
    "pr",
    "create",
    "--repo",
    "o/a",
    "--base",
    "develop",
    "--title",
    "fix $x {a} `b`",
    "--body",
    "run `gh pr merge` & (more)",
  ]);
});

test("fix r2: empty arguments do not shift gh api flags", () => {
  no("gh api -q '' -XDELETE repos/o/r", "gh-write");
  no("gh api -H '' --method=DELETE repos/o/r", "gh-write");
});

test("fewer false refusals: `.`, source, shells and -S only count where they run", () => {
  ok("git add . && git commit -m x");
  ok("git diff -- .");
  ok("git commit -S -m x");
  for (const c of [
    ". ./x.sh && gh pr merge 3",
    "echo 'gh pr merge 3' | bash",
    "env -S 'gh pr merge 3'",
    "sudo -u me bash x.sh && gh pr view 1",
  ])
    no(c, "unclear-command");
});

test("fix r1 R10: eval, source, builtin and shells are refused anywhere in a gh or git segment", () => {
  for (const c of [
    "builtin eval 'gh pr merge 3 --repo o/api'",
    "echo 'gh pr merge 3 --repo o/api' | setsid bash",
    "env -iS 'gh pr merge 3 --repo o/api'",
    "git diff scripts/bash",
    ". ./x.sh && gh pr merge 3",
  ])
    no(c, "unclear-command");
  ok("git add . && git commit -S -m x");
  ok("git diff -- .");
  no("git --attr-source HEAD push origin main");
  no("git --config-env x=y push origin main");
});

test("F2: a write behind any launcher is found; reads and plain text stay allowed", () => {
  for (const c of [
    "rtk gh pr merge 1",
    "caffeinate -i gh pr merge 1",
    "setsid gh pr merge 1",
    "npx gh pr merge 1",
    "find . -exec gh pr merge 1 ';'",
    "GH pr merge 1",
    "/usr/local/bin/GH pr merge 1",
    "setsid bash -c 'gh pr merge 1'",
    ["caffeinate", "-i", "gh", "pr", "merge", "1"],
  ])
    no(c, "no-merge");
  for (const c of ["rtk git push origin main", "rtk git -C /x push origin main", "GIT push origin main"])
    no(c, "protected-branch");
  no("rtk git --attr-source HEAD push origin main", "unclear-command");
  expect(simpleCommands("rtk gh pr view 1")).toEqual([
    ["rtk", "gh", "pr", "view", "1"],
    ["gh", "pr", "view", "1"],
  ]);
  for (const c of [
    "rtk gh pr view 1 --repo o/api",
    "rtk git status",
    "which gh",
    "command -v gh",
    "brew install git --quiet",
    "npx gh-pages --help",
    "echo gh is great",
    ["echo", "gh is great"],
    ["git", "commit", "-m", "run gh pr merge"],
    ["git", "commit", "-m", "gh", "pr", "merge"],
    ["gh", "pr", "comment", "1", "--repo", "o/a", "--body", "gh pr merge 1 && git push origin main"],
    ["gh", "pr", "comment", "1", "--repo", "o/a", "--body", "git", "push"],
  ])
    ok(c);
});

const INDIRECT_PUSHES: (string | string[])[] = [
  "git subtree push --prefix x https://github.com/o/api.git bot/1-x",
  "git subtree --prefix x push origin bot/1-x",
  "git lfs push origin bot/1-x",
  "git send-pack origin bot/1-x",
  "git submodule foreach 'git push origin x'",
  "git submodule foreach --recursive git push origin x",
  "git submodule foreach 'gh pr comment 1 --repo o/api --body hi'",
  "git rebase --exec 'git push origin x' main",
  "git rebase --exec='git push origin x' main",
  "git rebase -x 'gh pr merge 1' main",
  ["git", "-C", "/x", "rebase", "-ix", "git push origin x", "main"],
  "rtk git rebase --exec 'git push origin x' main",
  "rtk git lfs push origin bot/1-x",
];
test("F2: git subcommands that push or run a write are refused", () => {
  for (const c of INDIRECT_PUSHES) no(c, "indirect-push");
  for (const c of [
    "git subtree pull --prefix x origin develop",
    "git lfs pull",
    "git submodule update --init",
    "git submodule foreach 'git status'",
    "git submodule add https://github.com/o/gh",
    "git rebase origin/gh-pages",
    "git rebase bot/3-git-push-fix",
    "git rebase --exec 'bun test' main",
  ])
    ok(c);
});

test("F6: refused commands and reasons never show a credential", () => {
  const events: string[] = [];
  const store = { addEvent: (e: { detail: string }) => events.push(e.detail) };
  const url = "https://user:TOKEN123@github.com/o/api.git";
  recordDenied(store, () => 1, "r", ["git", "push", url, "ssh://user:TO/KEN123@h/x"]);
  recordDenied(store, () => 1, "r", ["git", "push", `https://user:${"TOKEN123".repeat(40)}@github.com/o/a`]);
  expect(events[0]).toBe("r: git push https://***@github.com/o/api.git ssh://***@h/x");
  const reasons = [
    ["git", "push", "--receive-pack", "x", url],
    ["gh", "api", "-XDELETE", url],
    ["gh", "--token=TOKEN123", "pr"],
    ["gh", "--token", "TOKEN123"],
    ["gh", "auth", "--with-token=TOKEN123"],
  ].map((c) => {
    const v = checkCommand(c, o);
    return v.allow ? "ALLOWED" : v.reason;
  });
  for (const t of [...events, ...reasons]) {
    expect(t).not.toBe("ALLOWED");
    for (const part of ["TOKEN", "KEN123", "user:"]) expect(t).not.toContain(part);
  }
});
