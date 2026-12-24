import { expect, test } from "bun:test";
import { checkCommand, parseGhApi, simpleCommands } from "../../src/core/guard";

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
