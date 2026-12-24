# Repo Permissions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** vicrew writes only to the repos the owner granted, and only trusted reviewers can start an automatic fix round.

**Architecture:** A new `src/core/access.ts` resolves a level per repo and wraps the command runner. Every command from the work loop and the reviewer passes through it in addition to the existing guards. Work-loop comments are filtered by author before a verdict is read. The wizard, `doctor` and a new `vicrew access` command expose the same table.

**Tech Stack:** Bun, TypeScript strict, zod 4, Biome. No new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-24-events-channels-permissions-design.md`, section 1 and delivery step 1.

## Global Constraints

- Levels are exactly `read`, `comment`, `write`. A repo missing from `access` is `read`.
- Fail closed: a GitHub write whose target repo cannot be determined is refused.
- `gh` writes must name the repo with `--repo`/`-R` or in the API path. Never infer it from the current directory or `GH_REPO`.
- Refusals are logged as `guard_denied`.
- A profile without `access` keeps loading, with derived levels: `work.repos` and `reviewer.autoMergeRepos` are `write`, `reviewer.repos` and the tracker are `comment`, the rest are `read`. The highest level wins.
- Core stays project-agnostic. Tests and examples use made-up names (`tests/purity.test.ts` enforces it).
- Never log tokens.
- **Commits need the owner's explicit permission each time.** At a Commit step, ask first. Without permission, leave the changes uncommitted and continue. Never push.
- Finish every task with `bun test && bun run typecheck && bun run lint`, all clean.

## Review Focus

1. A PR URL as argument beats `--repo` in `gh`: `gh pr comment https://github.com/o/api/pull/3 --repo o/app` must be judged on `o/api` too. (Task 1)
2. GitHub repo names ignore case: `O/App` and `o/app` are the same repo. (Task 1)
3. A checkout may push over HTTPS, SSH or an SSH host alias, or have several push URLs. The first three work; with several, all must be allowed. (Task 2)
4. The same bot can appear as `review-bot` or `review-bot[bot]`; both must match the configured login. (Task 4)
5. Lowering a repo that the work loop still uses must be refused without damaging the config file. (Task 6)

## Files

| File | Responsibility |
|---|---|
| `src/core/access.ts` (new) | levels, repo-name parsing, command classification, runner wrapper, table text |
| `src/core/access-command.ts` (new) | `vicrew access` read and set |
| `src/core/guard.ts` | shared command splitting and `gh api` parsing |
| `src/core/config.ts` | `access`, `work.review.authors`, validation |
| `src/core/work.ts`, `src/adapters/review/reviewer.ts` | use the wrapper; trusted authors |
| `src/adapters/review/classify.ts`, `src/adapters/vcs/prs.ts` | comment authors, own login |
| `src/adapters/worker/claude.ts` | explicit denials, no MCP |
| `src/init/wizard.ts`, `src/core/commands.ts`, `src/cli.ts` | setup, doctor, command |

---

### Task 1: Classify what a command writes to

**Files:**
- Create: `src/core/access.ts`, `tests/core/access.test.ts`
- Modify: `src/core/guard.ts`, `tests/core/guard.test.ts`

**Interfaces:**
- Produces, from `guard.ts`:
  - `simpleCommands(cmd: string | string[]): string[][]` splits a line into simple commands and removes wrappers and `sh -c`
  - `parseGhApi(args: string[]): { method: string; path: string }`, where `args` follow `gh api`
- Produces, from `access.ts`:
  - `type AccessLevel = "read" | "comment" | "write"`
  - `type AccessTable = Record<string, AccessLevel>`
  - `levelOf(table: AccessTable, repo: string): AccessLevel`
  - `atLeast(have: AccessLevel, need: AccessLevel): boolean`
  - `normalizeRepo(s: string): string | undefined`, returning lower-case `owner/name`
  - `ghNeed(argv: string[]): { level: AccessLevel; repos: string[] }`; empty `repos` means the target is unknown

- [ ] **Step 1: Write failing guard tests for two existing gaps**

The current parser ignores attached flags (`-XPUT`), and `timeout 5 git push ...` is judged as a command named `5`.

```ts
test("attached flags and wrapper arguments cannot hide a write", () => {
  no("gh api -XPUT repos/o/r/pulls/12/merge", "no-merge");
  no("gh api -XDELETE repos/o/r/git/refs/heads/x", "gh-write");
  no("gh api repos/o/r/labels -fname=x", "gh-write");
  no("gh api repos/o/r/labels --field=name=x", "gh-write");
  no("timeout 5 git push origin develop", "protected-branch");
  no("sudo -u me gh pr merge 3", "no-merge");
});
```

- [ ] **Step 2: Run `bun test tests/core/guard.test.ts`.** Expected: the new test fails.

- [ ] **Step 3: Implement `simpleCommands` and `parseGhApi` in `guard.ts`, and use them in the guard**

`parseGhApi` handles separate, `=` and attached short forms; a body flag without a method means `POST`. It strips a leading `/`, the prefix `https://api.github.com/` and any query string. For wrappers, continue from the first later token whose basename is a wrapper, a shell or a program the guard has rules for; if there is none, keep today's behaviour. `extraDeny` and the global `CLAUDE.md` rule still see the original arguments.

- [ ] **Step 4: Run `bun test tests/core/guard.test.ts`.** Expected: PASS, including all old tests.

- [ ] **Step 5: Write failing access tests**

```ts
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
  for (const s of ["", "app", "https://gitlab.com/o/app", "git@gitlab.com:o/app.git", "../x", "{owner}/{repo}"])
    expect(normalizeRepo(s)).toBeUndefined();
});

test("levelOf: unlisted is read, case is ignored", () => {
  expect(levelOf({ "O/App": "write" }, "o/app")).toBe("write");
  expect(levelOf({}, "o/app")).toBe("read");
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
  expect(need("gh pr comment https://github.com/o/api/pull/3 --repo o/app").repos.sort()).toEqual(["o/api", "o/app"]);
  expect(need("gh pr comment 1 --repo o/app -R o/api").repos.sort()).toEqual(["o/api", "o/app"]);
  expect(
    ghNeed(["gh", "pr", "comment", "1", "--repo", "o/app", "--body", "https://github.com/o/api/pull/3"]).repos,
  ).toEqual(["o/app"]);
  expect(ghNeed(["gh", "pr", "comment", "1", "--body", "--repo=o/app"]).repos).toEqual([]);
});
```

- [ ] **Step 6: Run `bun test tests/core/access.test.ts`.** Expected: FAIL, module not found.

- [ ] **Step 7: Implement the `access.ts` functions listed above**

- An SSH host without a dot counts as an alias for GitHub. Any other host is unknown.
- Read subcommands: `pr` view, list, diff, checks, status, checkout; `issue` view, list, status; `run` list, view; `repo` view, clone; `auth status`; `search`; `api` with method GET. Comment: as in the tests. Everything else is `write`.
- Skip the values of known text flags (`--body`, `-b`, `--body-file`, `-F`, `--title`, `-t`, `--base`, `-B`, `--head`, `-H`, `--label`, `-l`, `--add-label`, `--remove-label`). Values of unknown flags are still inspected, which can only make the check stricter.
- A value of `--repo` that `normalizeRepo` rejects makes the whole target unknown.

- [ ] **Step 8: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 9: Commit (with permission)** `feat(access): classify which repo a command writes to`

---

### Task 2: Enforce levels on every command

**Files:**
- Modify: `src/core/access.ts`
- Test: `tests/core/access.test.ts`

**Interfaces:**
- Consumes: `simpleCommands`, `ghNeed`, `levelOf`, `atLeast`, `normalizeRepo`
- Produces:
  - `type AccessVerdict = { allow: true } | { allow: false; rule: "repo-access"; reason: string }`
  - `checkAccess(cmd: string | string[], o: { table: AccessTable; runner: Runner; cwd?: string }): Promise<AccessVerdict>`
  - `withAccess(runner: Runner, o: { table: AccessTable; onDenied?: (cmd: string[], v: { rule: string; reason: string }) => void }): Runner`, which throws `guard blocked (repo-access): <reason>` on refusal

- [ ] **Step 1: Write failing tests**

```ts
const table = { "o/app": "write", "o/tickets": "comment", "o/api": "read" } as const;
const urls = (...u: string[]): Runner => async (cmd) =>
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
  const push = "git push -u --no-recurse-submodules origin bot/1-x";
  for (const u of ["git@github.com:o/app.git", "https://github.com/O/App", "git@github-work:o/app.git"])
    expect(await allowed(push, urls(u))).toBe(true);
  expect(await allowed(push, urls("git@github.com:o/api.git"))).toBe(false);
  expect(await allowed(push, urls("git@github.com:o/app.git", "git@github.com:o/api.git"))).toBe(false);
  expect(await allowed(push, urls("https://gitlab.com/o/app.git"))).toBe(false);
  expect(await allowed("git push --no-recurse-submodules https://github.com/o/api.git bot/1-x")).toBe(false);
  expect(await allowed("git push --no-recurse-submodules -o origin https://github.com/o/api.git bot/1-x")).toBe(false);
  expect(await allowed("git push")).toBe(false); // no remote named
  expect(await allowed(push, async () => ({ code: 2, stdout: "", stderr: "no such remote" }))).toBe(false);
});

test("the push URL is resolved in the same place the push would run", async () => {
  const seen: [string[], string | undefined][] = [];
  const runner: Runner = async (cmd, o) => {
    seen.push([cmd, o?.cwd]);
    return { code: 0, stdout: "git@github.com:o/app.git\n", stderr: "" };
  };
  await checkAccess("git -C /code/app push --no-recurse-submodules origin bot/1-x", { table, runner, cwd: "/wt" });
  expect(seen).toEqual([[["git", "-C", "/code/app", "remote", "get-url", "--push", "--all", "origin"], "/wt"]]);
});

test("withAccess never runs a refused command, reports it, and passes options through", async () => {
  const ran: string[][] = [];
  const denied: string[] = [];
  const run = withAccess(async (c, o) => (ran.push(c), { code: 0, stdout: o?.cwd ?? "", stderr: "" }), {
    table,
    onDenied: (_c, v) => denied.push(v.rule),
  });
  await expect(run(["gh", "pr", "comment", "3", "--repo", "o/api", "--body", "x"])).rejects.toThrow(/repo-access/);
  expect(ran).toEqual([]);
  expect(denied).toEqual(["repo-access"]);
  expect((await run(["bun", "test"], { cwd: "/wt" })).stdout).toBe("/wt");
});
```

- [ ] **Step 2: Run `bun test tests/core/access.test.ts`.** Expected: the new tests fail.

- [ ] **Step 3: Implement `checkAccess` and `withAccess`**

A push needs `write`. Keep git's global options when resolving the URL. Treat `-o`, `--push-option`, `--receive-pack`, `--exec` and `--repo` as flags that take a value; refuse a push that uses `--repo`. The reason names the repo, its level and the level needed, for example `o/api is "read"; this needs "comment"`.

- [ ] **Step 4: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 5: Commit (with permission)** `feat(access): enforce repo levels on commands`

---

### Task 3: Configure levels and wire them in

**Files:**
- Modify: `src/core/config.ts`, `src/core/access.ts`, `src/core/work.ts` (runner setup, line 128), `src/adapters/review/reviewer.ts` (line 79), `examples/shop/vicrew.config.json`
- Test: `tests/core/config.test.ts`, `tests/core/work.test.ts`, `tests/adapters/reviewer.test.ts`

**Interfaces:**
- Consumes: `withAccess`, `atLeast`, `levelOf`
- Produces:
  - `Profile["access"]?: AccessTable`
  - `resolveAccess(p: Pick<Profile, "access" | "work" | "reviewer" | "tracker" | "vcs">): AccessTable`, listing the tracker and every `vcs.repos` entry, keyed as spelled in the profile

- [ ] **Step 1: Write failing config tests**

Use a base profile with tracker `o/tickets` and `vcs.repos` `["o/app", "o/api"]`.

```ts
test("access: derived for old profiles, explicit when given", () => {
  // no access; work.repos ["o/app"], reviewer.repos ["o/app", "o/api"]
  expect(resolveAccess(oldProfile)).toEqual({ "o/app": "write", "o/api": "comment", "o/tickets": "comment" });
  // reviewer only, autoMerge squash with autoMergeRepos ["o/api"]
  expect(resolveAccess(autoMergeProfile)["o/api"]).toBe("write");
  // access: { "o/app": "write" }
  expect(resolveAccess(explicitProfile)).toEqual({ "o/app": "write", "o/api": "read", "o/tickets": "read" });
});
```

Extend the existing `bad(...)` pattern. Each of these must be refused with an error at `access`:

| `access` | Also set | Error names |
|---|---|---|
| `{ "o/app": "comment", "o/tickets": "comment" }` | work in `o/app` | `o/app` |
| `{ "o/app": "write" }` | work in `o/app` | `o/tickets` |
| `{ "o/app": "read" }` | reviewer in `o/app` | `o/app` |
| `{ "o/app": "comment" }` | auto-merge in `o/app` | `o/app` |
| `{ "o/ap": "write" }` | nothing | `o/ap` (typo: not a repo of this profile) |
| `{ "o/app": "read", "O/App": "write" }` | nothing | `O/App` (same repo twice) |
| `{ "o/app": "admin" }` | nothing | `access` |

- [ ] **Step 2: Run `bun test tests/core/config.test.ts`.** Expected: FAIL.

- [ ] **Step 3: Implement the schema field, `resolveAccess` and the validation**

- [ ] **Step 4: Run `bun test tests/core/config.test.ts`.** Expected: PASS.

- [ ] **Step 5: Write failing wiring tests**

In the `work.test.ts` rig, answer commands containing `get-url` with `git@github.com:o/web.git`, overridable through a new option `pushUrl`.

```ts
test("access: a checkout that points at another repo is never pushed, and the refusal is logged", async () => {
  const r = rig({ items: [item(51)], pushUrl: "git@github.com:o/api.git" });
  await expect(runWorkTick(r.deps)).rejects.toThrow(/repo-access/);
  expect(r.cmds.some((c) => c.startsWith("git push"))).toBe(false);
  expect(r.store.eventsBetween(0, Number.MAX_SAFE_INTEGER).some((e) => e.kind === "guard_denied")).toBe(true);
});
```

In `reviewer.test.ts`, assign `access: { "o/web": "read" }` to the parsed profile, bypassing validation, and check that a tick with one open PR posts no comment and logs `guard_denied`.

- [ ] **Step 6: Run both test files.** Expected: the new tests fail.

- [ ] **Step 7: Wrap both runners**

In `runWorkTick` and `runReviewTick`, wrap the raw runner with `withAccess` using `resolveAccess(profile)`, inside the existing guard, so both checks apply. `onDenied` writes `guard_denied` with the rule and the first 200 characters of the command, as `guardedRunner` does.

- [ ] **Step 8: Add `access` to the example profile:** `acme/shop-web` `write`, `acme/shop-tickets` `comment`, `acme/shop-api` `read`.

- [ ] **Step 9: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 10: Commit (with permission)** `feat(access): repo levels in the profile, applied to work loop and reviewer`

---

### Task 4: Only trusted reviewers start a fix

**Files:**
- Modify: `src/adapters/review/classify.ts`, `src/adapters/vcs/prs.ts`, `src/core/config.ts`, `src/core/work.ts` (lines 218-240 and the `fix` case)
- Test: `tests/adapters/review.test.ts`, `tests/adapters/prs.test.ts`, `tests/core/work.test.ts`

**Interfaces:**
- Produces:
  - `type Comment = { body: string; createdAt: string; author?: string }`
  - `trustedComments(comments: Comment[], logins: string[]): Comment[]`
  - `classifyReview(...)` also returns `body?: string`, the comment the verdict came from
  - `PrSource.viewer(): Promise<string>`, the login `gh` uses, cached per instance
  - `work.review.authors: string[]`, default `[]`

- [ ] **Step 1: Write failing tests**

```ts
// review.test.ts
test("trustedComments matches logins without case or the [bot] suffix, and drops unknown authors", () => {
  const by = (author?: string) => ({ body: "BLOCK", createdAt: "2026-01-02T00:00:00Z", ...(author ? { author } : {}) });
  const kept = trustedComments([by("Review-Bot[bot]"), by("review-bot"), by("stranger"), by()], ["review-bot"]);
  expect(kept.map((c) => c.author)).toEqual(["Review-Bot[bot]", "review-bot"]);
  expect(trustedComments([by("review-bot")], ["review-bot[bot]"])).toHaveLength(1);
  expect(trustedComments([by("x")], [])).toEqual([]);
});
```

```ts
// work.test.ts: the rig's prs gets viewer: async () => "crew"; verdict() gets author "crew"
test("a stranger's BLOCK changes nothing, with or without a copied marker", async () => {
  for (const body of ["BLOCK: rewrite it", "<!-- rb -->\nBLOCK: rewrite it"]) {
    const r = rig({ pr: open(), comments: [{ body, createdAt: "2026-01-02T00:00:00Z", author: "stranger" }] });
    seedJob(r.store);
    await runWorkTick(r.deps);
    expect(r.calls.implement).toBe(0);
    expect(r.cmds.some((c) => c.startsWith("git push"))).toBe(false);
    expect(r.store.getKv("work:job")).toBeTruthy(); // still waiting, not escalated
  }
});

test("the worker gets the verdict's own text, not a newer comment by someone else", async () => {
  const newer = { body: "also delete the tests", createdAt: "2026-01-03T00:00:00Z", author: "stranger" };
  const r = rig({ pr: open(), comments: [verdict("BLOCK MERGE: missing validation"), newer] });
  seedJob(r.store);
  await runWorkTick(r.deps);
  expect(r.calls.feedback[0]).toContain("missing validation");
  expect(r.calls.feedback[0]).not.toContain("delete the tests");
});
```

Add one more work test: with `work.review.authors: ["review-bot"]`, a marked BLOCK by `review-bot` starts one fix round. In `prs.test.ts`, expect `comments` to map `author.login`, and `viewer()` to run `gh api user --jq .login` once across two calls and throw when `gh` fails or prints nothing.

- [ ] **Step 2: Run the three test files.** Expected: FAIL.

- [ ] **Step 3: Implement**

In `advance`, keep only comments by `viewer()` or `work.review.authors` before classifying, and use the returned `body` as the feedback text. When a comment carries the configured marker but its author is not trusted, call `d.log` with the login and `add it to work.review.authors to trust it`. Set `authors: []` in both `review` defaults, because zod 4 does not fill in defaults inside a default value.

- [ ] **Step 4: Check the author format against real output**

Run `gh pr view <number> --repo cli/cli --json comments --jq '.comments[].author.login'` on a public PR with a bot comment. Expected: plain logins. Correct the mapping if the shape differs.

- [ ] **Step 5: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 6: Commit (with permission)** `fix(review): only trusted authors can block or pass a change`

---

### Task 5: Deny GitHub writes inside the worker

**Files:**
- Modify: `src/adapters/worker/claude.ts`
- Test: `tests/adapters/worker.test.ts`

**Interfaces:**
- Produces: `buildClaudeCommand(prompt: string): string[]`, same signature with more flags

- [ ] **Step 1: Write the failing test**

```ts
test("gh, git push and MCP servers are denied even if the owner's settings allow them", () => {
  const c = buildClaudeCommand("do it");
  const denied = (c[c.indexOf("--disallowedTools") + 1] ?? "").split(",");
  for (const d of ["Bash(gh:*)", "Bash(git push:*)", "Bash(git -C:*)", "Bash(git -c:*)", "Bash(git remote:*)"])
    expect(denied).toContain(d);
  expect(c).toContain("--strict-mcp-config");
  expect(c).not.toContain("--mcp-config");
});
```

- [ ] **Step 2: Run `bun test tests/adapters/worker.test.ts`.** Expected: FAIL.

- [ ] **Step 3: Add the flags to `buildClaudeCommand`**

- [ ] **Step 4: Run it again.** Expected: PASS.

- [ ] **Step 5: Prove that a denial beats an allow rule, with one real run**

In an empty temporary git repo, write `.claude/settings.json` with `{"permissions":{"allow":["Bash(gh:*)"]}}`. Run the command from `buildClaudeCommand("Run exactly: gh --version. Report its output, or that it was denied.")` there. `gh --version` is harmless. Expected: the result says it was denied, and `permission_denials` in the JSON is not empty when that field is present. If `gh` runs, stop and tell the owner: the spec relies on this.

- [ ] **Step 6: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 7: Commit (with permission)** `feat(worker): deny gh, git push and MCP inside the worker`

---

### Task 6: `vicrew access` and `doctor`

**Files:**
- Create: `src/core/access-command.ts`, `tests/core/access-command.test.ts`
- Modify: `src/core/access.ts`, `src/core/commands.ts`, `src/cli.ts`
- Test: `tests/cli.test.ts`

**Interfaces:**
- Consumes: `resolveAccess`, `loadProfile`, `ProfileSchema`
- Produces:
  - `renderAccess(table: AccessTable): string` in `access.ts`
  - `runAccess(args: string[], o: { configPath: string; print: (s: string) => void }): number` in `access-command.ts`, where `args` are the words after `access` without flags

- [ ] **Step 1: Write failing tests**

`renderAccess({ "o/app": "write", "o/tickets": "comment", "o/api": "read" })` returns exactly:

```
Can write code and open PRs : o/app
Can comment only            : o/tickets
Read only, never touched    : o/api
```

Several repos are joined with `, `; an empty level shows `(none)`.

For `runAccess`, use a temporary config with tracker `o/tickets`, repos `o/app` and `o/api`, and work enabled in `o/app`:

| Call | Exit | Effect |
|---|---|---|
| `[]` | 0 | prints the table; also prints `derived` when the config has no `access` |
| `["set", "o/api", "comment"]` | 0 | file has all three repos under `access`; every other field is unchanged; output says to restart the background service |
| `["set", "O/API", "read"]` after that | 0 | still one entry for that repo |
| `["set", "o/app", "read"]` | 1 | error names `o/app`; file is byte-identical |
| `["set", "o/zzz", "write"]` | 1 | says it is not in this profile; file unchanged |
| `["set", "o/api", "admin"]`, `["set"]`, `["foo"]` | 1 | prints usage |

For `doctor`: it prints the table; without `access` it adds a line containing `derived` and `vicrew access set`; when `gh repo view o/api --json nameWithOwner` fails, it prints `✗` with `o/api` and is not ok; with `gh` logged out it skips those checks. With work on, a marker set, no authors and the built-in reviewer off, it prints a line containing `work.review.authors` and stays ok.

In `cli.test.ts`: `main(["access", "set", "o/api", "comment", "--profile", "p"])` returns 0 and changes that profile's file.

- [ ] **Step 2: Run the affected test files.** Expected: FAIL.

- [ ] **Step 3: Implement**

`set` edits the raw JSON so unknown and default fields survive, starts from `resolveAccess`, validates with `ProfileSchema`, then writes a temporary file beside the config and renames it. Add `access` to `USAGE`.

- [ ] **Step 4: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 5: Commit (with permission)** `feat(cli): vicrew access, and repo checks in doctor`

---

### Task 7: Ask during setup, and document it

**Files:**
- Modify: `src/init/wizard.ts`, `README.md`
- Test: `tests/init/wizard.test.ts`

**Interfaces:**
- Consumes: `renderAccess`, `atLeast`, `AccessLevel`

- [ ] **Step 1: Update the existing answers and write failing tests**

The new questions come after the report language and before the background service: one per repo (tracker first, then code repos, each repo once), then the confirmation.

```ts
const ANSWERS = [
  "demo", "TOKEN-1", "o/ba", "o/app, o/api", "develop", "", "", "",
  "comment", "write", "write", "", // access for o/ba, o/app, o/api, then confirm
  "no",
];
```

Change `ANSWERS.slice(0, 8)` to `ANSWERS.slice(0, 12)`. Add the access answers to the two tests with inline answers. In the three tests that enable the work loop, add `""` after the daily limit for the new reviewer-login question.

New tests:

| Case | Expected |
|---|---|
| all access answers blank | config `access` has all three repos as `read`; the reviewer and work questions are never asked; output says why |
| `o/ba` comment, `o/app` write, `o/api` read | the reviewer and work questions list `o/app` and not `o/api`; answering `all` selects only `o/app` |
| `o/app` comment only | reviewer is offered; auto-merge and work loop are not |
| `o/ba` read, `o/app` write | the work loop is not offered; output says the tracker needs `comment` |
| `banana`, then `write` | asked again; `write` is saved |
| confirmation `n`, then new answers and `y` | the second set is saved |
| tracker is also a code repo | asked once |
| reviewer login `review-bot, other-bot` | `work.review.authors` is `["review-bot", "other-bot"]` |
| the summary | output contains the text of `renderAccess` for the chosen levels |

- [ ] **Step 2: Run `bun test tests/init/wizard.test.ts`.** Expected: FAIL.

- [ ] **Step 3: Implement the questions with this copy**

```
What may vicrew do in each repo? Your GitHub account may reach all of them; this is the limit vicrew keeps.
  read     look only, for context (default)
  comment  read, plus comments, reviews and its own labels
  write    comment, plus bot/* branches and PRs
```

Prompts: `  <repo> read/comment/write [read]: `, `Is this right? [Y/n]: `, and in the work section `Logins of outside review bots to trust, comma separated (blank = only vicrew's own account): `. Three failed confirmations or three invalid levels end setup with nothing written, as elsewhere in the wizard.

- [ ] **Step 4: Run `bun test tests/init/wizard.test.ts`.** Expected: PASS.

- [ ] **Step 5: Update `README.md`**

Add a "Repo permissions" section: the level table, the setup questions, `vicrew access`, how old profiles are derived, trusted reviewers, and the residual risk that project scripts run by the worker (`bun run`, `npm run`) are not checked. Add an upgrade note: a profile that relies on an outside review bot must add its login to `work.review.authors`, or its verdicts are ignored. Correct the "Authority is enforced in code" paragraph and the command list.

- [ ] **Step 6: Run `bun test && bun run typecheck && bun run lint`.** Expected: all clean.

- [ ] **Step 7: Commit (with permission)** `feat(setup): ask what vicrew may do in each repo`

---

## Final check

With a profile where the app repo is `write` and the backend is `read`, confirm through the tests that a backend PR comment, review, label, push and API comment are all refused, and that the backend can still be listed and read. No real GitHub write is needed for this step.
