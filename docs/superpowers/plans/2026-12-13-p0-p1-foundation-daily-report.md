# vicrew P0+P1: Foundation and Daily Report — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A generic, installable `vicrew` CLI/daemon that loads a project profile, sends a daily report (yesterday / today / blockers) to Zalo at the configured time, and ships a generic example profile.

**Architecture:** Bun + TypeScript core with adapters behind interfaces (notify, tracker, vcs, exec). Pure functions for report building and schedule decisions; side effects only in adapters and the daemon loop. State in SQLite (`bun:sqlite`) under `~/.vicrew/<profile>/`.

**Tech Stack:** Bun, TypeScript (strict), Biome, `bun:test`, `zod`, `bun:sqlite`, `gh` CLI, Zalo Bot HTTP API, launchd.

**Spec:** `docs/superpowers/specs/2026-12-13-vicrew-design.md`

**Out of scope (later plans):** P2 work loop + command guard + review adapter, P3 Herdr, P4 knowledge engine, P5 more repos/idle modes.

## Global Constraints

- Bun (not npm/yarn/pnpm), Biome (not ESLint/Prettier), TypeScript `strict: true`.
- Core (`src/`) contains **no** project-specific strings: a test fails if any tracked file matches the denylist of project, company or product names. Project facts live only in profiles/config under `~/.vicrew/<name>/`.
- Default timezone `Asia/Ho_Chi_Minh`; default report time `07:00`.
- Zalo: `POST https://bot-api.zaloplatforms.com/bot<TOKEN>/sendMessage`, JSON `{chat_id, text}`, text max 2000 chars (split, never truncate silently).
- Tokens never appear in logs, errors, or git. `secrets.env` and `.vicrew/` are git-ignored.
- Chat limits: dedupe identical message within 24h, cap 20 messages/day (config).
- Notifier and report generation never throw into the daemon loop; failures are logged and the loop continues.
- **Commit steps: per the owner's global rule, ask for explicit permission before each `git commit`/`git push`.** Do not push without being asked.

## Review Focus

1. Report text over 2000 chars or containing Vietnamese diacritics/emoji: split on line boundaries, each part ≤2000, no part empty, order preserved.
2. Mac asleep/daemon down across 07:00: report sends once on next start the same local day; never twice; a new day resets.
3. Machine timezone differs from profile timezone: "today"/"yesterday" computed in profile tz.
4. `gh` missing or unauthenticated: report still sends, with the section marked unavailable instead of crashing.
5. Missing/empty secrets or bad config: `doctor` reports exactly what is missing; daemon exits non-zero with a clear message (no crash loop with token in output).
6. Herdr not installed: `office install` explains how to install and changes nothing; the daemon keeps working with the no-op visual.
7. Installer run twice, or on a machine missing bun/gh/git: second run updates and resumes; missing tools give an actionable message, never a half-installed state.
8. Two daemon instances: second one refuses to start (pid lock).

## File Structure

```
package.json, tsconfig.json, biome.json, .gitignore
src/cli.ts                     entry: init | doctor | run | report | status
src/core/config.ts             zod schema, loadProfile(), loadSecrets()
src/core/paths.ts              profileDir(), home resolution
src/core/state.ts              SQLite Store
src/core/schedule.ts           shouldSendDailyReport(), localDate()
src/core/report.ts             buildReport(), renderReport()
src/core/daemon.ts             run loop + pid lock
src/util/exec.ts               Runner interface + bunRunner
src/adapters/notify/types.ts   Notifier
src/adapters/notify/zalo.ts    ZaloNotifier
src/adapters/notify/guarded.ts dedupe + daily cap wrapper
src/adapters/tracker/types.ts  Tracker
src/adapters/tracker/github.ts GithubTracker
src/adapters/vcs/types.ts      Vcs
src/adapters/vcs/github.ts     GithubVcs
src/init/wizard.ts             guided setup
src/init/launchd.ts            plist renderer/installer
src/init/setup.ts              one-shot guided setup orchestrator
install.sh                     one-command installer
src/adapters/visual/*          Herdr OSC 7501 emitter + office layout installer
examples/shop/vicrew.config.json, README.md
tests/**                       mirrors src
```

---

### Task 1: Scaffold

**Files:** Create `package.json`, `tsconfig.json`, `biome.json`, `.gitignore`, `src/cli.ts`, `tests/purity.test.ts`.

**Interfaces:** Produces scripts `test` (`bun test`), `lint` (`biome check .`), `typecheck` (`tsc --noEmit`).

- [ ] **Step 1: Failing test** `tests/purity.test.ts` — `test("core has no project-specific strings")`: read every tracked text file in the repo, assert none matches the denylist (spelled in pieces inside the test so the test itself does not contain the names).
- [ ] **Step 2:** Run `bun test` → FAIL (no files / no project) — then create the project files so the test runs and passes trivially on an empty `src/cli.ts` that prints usage.
- [ ] **Step 3:** `.gitignore` lists `node_modules`, `.vicrew/`, `secrets.env`, `*.log`, `evidence/`. Add dependency `zod`.
- [ ] **Step 4:** Run `bun test && bun run lint && bun run typecheck` → all pass.
- [ ] **Step 5: Commit** (ask owner first): `chore: scaffold bun/ts/biome project`.

### Task 2: Config and secrets

**Files:** Create `src/core/config.ts`, `src/core/paths.ts`; Test `tests/core/config.test.ts`.

**Interfaces:**
- Produces: `type Profile = z.infer<typeof ProfileSchema>`; `loadProfile(path: string): Profile`; `loadSecrets(path: string): Record<string,string>`; `profileDir(name: string, env?: NodeJS.ProcessEnv): string` (→ `$VICREW_HOME ?? ~/.vicrew` + `/<name>`).
- `Profile` fields: `name`, `timezone` (default `"Asia/Ho_Chi_Minh"`), `language` (`"vi"|"en"`, default `"vi"`), `report: {time: "HH:MM" default "07:00"}`, `notify: {type: "zalo", dailyCap: number default 20}`, `tracker: {type: "github", repo: string, claimLabel?: string, doneLabel?: string}`, `vcs: {type: "github", repos: string[], integrationBranch: string}`.

- [ ] **Step 1: Failing tests:** `defaults applied` (minimal config → timezone/time/cap defaults); `rejects bad time` ("7am" throws mentioning `report.time`); `loadSecrets parses KEY=VALUE, ignores comments/blank, strips quotes`; `profileDir honours VICREW_HOME`.
- [ ] **Step 2:** Run `bun test tests/core/config.test.ts` → FAIL.
- [ ] **Step 3:** Implement with zod; errors list every invalid path. `loadSecrets` never echoes values in errors.
- [ ] **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 3: State store

**Files:** Create `src/core/state.ts`; Test `tests/core/state.test.ts`.

**Interfaces:**
- Produces: `class Store { constructor(path: string | ":memory:"); getKv(k: string): string|undefined; setKv(k: string, v: string): void; addEvent(e: {ts: number; kind: string; ref?: string; detail?: string}): void; eventsBetween(fromMs: number, toMs: number): Event[]; }`
- Keys used later: `lastReportDate` (`YYYY-MM-DD`), `notify:sent:<sha256>` handled by guarded notifier via `getKv/setKv`.

- [ ] **Step 1: Failing tests:** `kv roundtrip + overwrite`; `eventsBetween is inclusive-from, exclusive-to and ordered by ts`; `persists across reopen` (temp file).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with `bun:sqlite`, create tables on open (`kv`, `events`).
- [ ] **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 4: Exec runner and Zalo notifier

**Files:** Create `src/util/exec.ts`, `src/adapters/notify/types.ts`, `src/adapters/notify/zalo.ts`; Test `tests/adapters/zalo.test.ts`.

**Interfaces:**
- `type Runner = (cmd: string[], opts?: {cwd?: string; timeoutMs?: number}) => Promise<{code: number; stdout: string; stderr: string}>`; `bunRunner: Runner`.
- `interface Notifier { send(text: string): Promise<{ok: boolean; error?: string}> }`.
- `class ZaloNotifier implements Notifier { constructor(o: {token: string; chatId: string; fetch?: typeof fetch}) }`.
- `splitMessage(text: string, max = 2000): string[]` exported from `zalo.ts`.

- [ ] **Step 1: Failing tests:** `splitMessage keeps parts ≤2000, splits on newline, preserves order and content when joined with "\n"`; `splitMessage hard-splits a single 5000-char line`; `counts characters not bytes (Vietnamese + emoji)`; `send posts {chat_id,text} to .../bot<token>/sendMessage per part` (fake fetch); `send returns ok:false with error text that does not contain the token` when fetch rejects or HTTP≥400; `never throws`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement; 20s timeout via `AbortSignal.timeout`; redact token in any error string.
- [ ] **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 5: Guarded notifier (dedupe + cap)

**Files:** Create `src/adapters/notify/guarded.ts`; Test `tests/adapters/guarded.test.ts`.

**Interfaces:** Consumes `Notifier`, `Store`. Produces `class GuardedNotifier implements Notifier { constructor(inner: Notifier, store: Store, o: {dailyCap: number; now?: () => number}) }`. Keys: `notify:sent:<sha256(text)>` = ts ms; counter `notify:count:<YYYY-MM-DD>`.

- [ ] **Step 1: Failing tests:** `identical text within 24h is not re-sent (ok:true, skipped)`; `same text after 24h is sent`; `21st message in a day is dropped with ok:false error "daily cap"`; `cap counter resets next day`; `failed send is not recorded as sent` (retry allowed).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 6: Tracker and VCS adapters (GitHub via gh)

**Files:** Create `src/adapters/tracker/{types,github}.ts`, `src/adapters/vcs/{types,github}.ts`; Tests `tests/adapters/{tracker,vcs}.test.ts` using a fake `Runner`.

**Interfaces:**
- `type Item = {id: string; title: string; url: string; labels: string[]; updatedAt: string; closedAt?: string}`.
- `interface Tracker { listOpen(): Promise<Item[]>; listClosedSince(iso: string): Promise<Item[]> }`.
- `type Pr = {repo: string; number: number; title: string; url: string; state: "open"|"merged"|"closed"; mergedAt?: string; isDraft: boolean}`.
- `interface Vcs { listOpenPrs(): Promise<Pr[]>; listMergedSince(iso: string): Promise<Pr[]> }`.
- `GithubTracker(runner, {repo, claimLabel?, doneLabel?})`, `GithubVcs(runner, {repos})`. Use `gh issue list --repo R --state open|closed --json ... --limit 100` and `gh pr list ... --json`.
- All methods reject with `AdapterUnavailable` (exported class, message without secrets) when `gh` exits non-zero or is missing.

- [ ] **Step 1: Failing tests:** `listOpen maps gh JSON to Item`; `listClosedSince filters by closedAt ≥ iso`; `listMergedSince spans multiple repos and filters by mergedAt`; `non-zero exit throws AdapterUnavailable`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 7: Report builder and renderer

**Files:** Create `src/core/report.ts`; Test `tests/core/report.test.ts`.

**Interfaces:**
- `type ReportInput = {date: string; yesterday: {events: Event[]; merged: Pr[]|null; closed: Item[]|null}; today: {openPrs: Pr[]|null; nextItems: Item[]|null}; blockers: string[]}` (`null` = source unavailable).
- `buildReport(input): Report`; `renderReport(r: Report, lang: "vi"|"en"): string`.
- `pickNextItems(open: Item[], o: {claimLabel?: string; doneLabel?: string; max: number}): Item[]` — default selection rule: exclude items having `claimLabel` or `doneLabel`, order by label `P1<P2<P3<none`, then oldest `updatedAt`.

- [ ] **Step 1: Failing tests:** `pickNextItems skips claimed/done and orders P1,P2,P3,none`; `render vi has headings "Hôm qua", "Hôm nay", "Vướng mắc"` and en has "Yesterday","Today","Blockers"; `empty yesterday renders an explicit "không có hoạt động" line`; `null source renders "(không lấy được dữ liệu: <source>)" and still renders the other sections`; `blockers empty renders "Không có"`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement pure functions. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 8: Schedule and daemon

**Files:** Create `src/core/schedule.ts`, `src/core/daemon.ts`; Tests `tests/core/schedule.test.ts`, `tests/core/daemon.test.ts`.

**Interfaces:**
- `localDate(nowMs: number, tz: string): string` (`YYYY-MM-DD`); `localMinutes(nowMs, tz): number`.
- `shouldSendDailyReport(nowMs: number, o: {tz: string; time: string; lastSentDate?: string}): boolean` — true iff local time ≥ `time` and `lastSentDate !== localDate(now)` (catch-up included).
- `runDaemon(deps: {profile: Profile; store: Store; sendReport: () => Promise<void>; now?: () => number; sleep?: (ms: number) => Promise<void>; signal?: AbortSignal}): Promise<void>` — ticks every 60s; sets `lastReportDate` only after `sendReport` resolves; catches and logs errors; acquires `profileDir/vicrew.pid` lock, refusing if the pid in it is alive.

- [ ] **Step 1: Failing tests:** `false before 07:00 local`; `true at 07:00 and later same day`; `false after sent today`; `true next day`; `uses profile tz not machine tz` (instant that is 06:30 in VN but 23:30 UTC previous day vs the reverse); `daemon sends once after a simulated sleep past 07:00 then not again on next ticks`; `daemon continues after sendReport throws and retries next tick`; `second daemon refuses with lock`; `stale pid file is taken over`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement with `Intl.DateTimeFormat` for tz math. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 9: CLI (run, report, status, doctor)

**Files:** Modify `src/cli.ts`; Create `src/core/compose.ts` (builds adapters from profile+secrets); Test `tests/cli.test.ts`.

**Interfaces:**
- `compose(profile, secrets, runner = bunRunner): {notifier: Notifier; tracker: Tracker; vcs: Vcs; store: Store}`.
- `generateReport(deps, nowMs): Promise<string>` in `src/core/report.ts` consumer path: gathers yesterday/today (profile tz), wraps each adapter call so `AdapterUnavailable` → `null`.
- CLI: `vicrew run --profile <name>`; `vicrew report --now [--dry-run]` (prints text; sends unless dry-run); `vicrew status`; `vicrew doctor` checks: config valid, secrets present (`ZALO_BOT_TOKEN`, `ZALO_CHAT_ID`), `gh auth status`, Zalo reachable, sqlite writable; prints one line per check with pass/fail and the fix hint; exit 1 if any fail.

- [ ] **Step 1: Failing tests:** `generateReport with gh failing still returns text containing the unavailable marker`; `report --dry-run prints and does not call notifier`; `doctor lists every missing secret key by name and exits 1`; `doctor never prints secret values`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 10: Init wizard and launchd installer

**Files:** Create `src/init/wizard.ts`, `src/init/launchd.ts`; Test `tests/init/launchd.test.ts`, `tests/init/wizard.test.ts`.

**Interfaces:**
- `renderPlist(o: {label: string; bunPath: string; cliPath: string; profile: string; home: string; logDir: string}): string` (KeepAlive true, RunAtLoad true, PATH includes `/opt/homebrew/bin`).
- `runWizard(io: {ask(q: string): Promise<string>; say(s: string): void}, deps: {notifier factory, runner}): Promise<void>` — steps, each printed in order: (1) how to create a Zalo bot (open the Zalo Bot platform/creator, create bot, copy token) — **verify the current official steps and the token/chat-id retrieval method (e.g. getUpdates) against Zalo Bot docs while implementing, and print those steps**; (2) ask token, (3) ask/obtain chat id, (4) send a test message and require success, (5) ask repo(s)/tracker repo/integration branch/report time/timezone, (6) write `~/.vicrew/<profile>/vicrew.config.json` and `secrets.env` with mode `0600`, (7) offer to install launchd plist (writes to `~/Library/LaunchAgents`, `launchctl bootstrap`) only after a yes.

- [ ] **Step 1: Failing tests:** `renderPlist contains label, KeepAlive, absolute program arguments and no token`; `wizard writes secrets.env with 0600 and config that passes loadProfile` (fake io, temp VICREW_HOME); `wizard aborts without writing if test message fails`; `wizard does not install launchd on "no"`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5: Commit** (ask owner first).

### Task 11: Generic example profile and smoke test

**Files:** Create `examples/shop/vicrew.config.json`, `examples/shop/README.md`; Test `tests/examples.test.ts`.

**Contents:** a made-up project: `name: "shop"`, tracker `{type:"github", repo:"acme/shop-tickets", claimLabel:"crew-doing", doneLabel:"done"}`, vcs repos `acme/shop-web`, `acme/shop-api`, `integrationBranch:"develop"`, `language:"en"`, report `07:00`, tz `Asia/Ho_Chi_Minh`. README: copy to `~/.vicrew/shop/`, run `vicrew setup`/`doctor`/`report --dry-run`, and state that real projects keep their profile privately under `~/.vicrew/<name>/`, never in this repository.

- [ ] **Step 1: Failing test:** `example profile passes loadProfile with the pinned values`.
- [ ] **Step 2:** Run → FAIL. **Step 3:** Create files. **Step 4:** Run `bun test && bun run lint && bun run typecheck` → all pass (including the repo-wide purity test).
- [ ] **Step 5: Manual smoke (read-only):** with a real private profile under `~/.vicrew/<name>/`, run `vicrew report --dry-run --profile <name>` against real GitHub; expect a rendered report with real item titles. A real Zalo send only with the owner's go-ahead.
- [ ] **Step 6: Commit** (ask owner first).

### Task 12: Herdr visualization (minimal, in P1)

**Files:** Create `src/adapters/visual/{types,osc,noop}.ts`, `src/adapters/visual/office.ts`; Modify `src/core/daemon.ts`, `src/cli.ts`; Test `tests/adapters/visual.test.ts`.

**Interfaces:**
- `type AgentState = "idle" | "working" | "done" | "blocked" | "error"`; `interface Visual { setState(role: string, state: AgentState, detail?: string): void }`.
- `OscVisual(write: (s: string) => void, app = "vicrew")` emits `\x1b]7501;state=<state>:app=<app>\x1b\\` (format taken from herdr.dev: `printf '\e]7501;state=blocked:app=my-agent\e\\'`; state names confirmed in `hc --skill`: `idle, working, done, blocked, error`; verified on 2026-12-13 that scripts emitting `printf '\033]7501;state=<s>:app=vicrew\033\\'` appear in the office as agents named `vicrew` with matching status once attached with `herdr-app do terminal.keep '{"terminal":"tN"}'`). `NoopVisual` does nothing. `chooseVisual(env)` returns `OscVisual` when stdout is a TTY or `HERDR` env is detected, else `NoopVisual`.
- `installOffice(deps: {runner: Runner; home: string; fs}): Promise<{ok: boolean; message: string}>` — if `herdr-app` is not on PATH or `~/.config/herdr-app` is missing, return `ok:false` with install instructions (macOS: download `https://releases.herdr.dev/app/Herdr.dmg` or the vendor `install.sh`; open the app once) and do nothing else. Otherwise clone `https://github.com/michaellandi/herdr-office-layout` into `~/.vicrew/vendor/herdr-office-layout`, copy `layouts/office.json`, `layouts/office.svg` into `<home>/layouts/`, copy `mods/office`, `mods/office-peek` into `<home>/mods/`, run `herdr-app check <home>/mods/office`, then `herdr-app do layout.switch '{"name":"office"}'`. Never overwrite Herdr's own files.
- Daemon: `working` while a report is generated/sent, `idle` after, `blocked` with detail when a send fails.
- CLI: `vicrew office install`.

- [ ] **Step 1: Failing tests:** `OscVisual writes the exact escape sequence for each state`; `NoopVisual writes nothing`; `installOffice returns ok:false with instructions and runs no commands when herdr-app is absent` (fake runner records calls); `installOffice with herdr present copies the four paths, runs check then layout.switch, in that order`; `daemon sets working then idle around a successful report and blocked on failure` (fake Visual).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5:** Manual: with Herdr installed, `vicrew office install` then `vicrew report --now --dry-run` and see the agent move to a desk. **Step 6: Commit** (ask owner first).

### Task 13: One-command install and `vicrew setup`

**Files:** Create `install.sh`, `src/init/setup.ts`; Modify `src/cli.ts`; Test `tests/init/setup.test.ts`, `tests/install.test.ts`.

**Interfaces:**
- `runSetup(io, deps): Promise<{ok: boolean; steps: {name: string; status: "done"|"skipped"|"failed"; hint?: string}[]}>` runs, in order: wizard (Task 10) → `doctor` (Task 9) → Herdr check (installed? else print install instructions and mark `skipped`) → `installOffice` (Task 12, only if Herdr present) → launchd install (only after an explicit yes). A failed step stops the run and prints the fix; re-running `setup` is idempotent (skips completed steps, never overwrites existing secrets without asking).
- `install.sh` (POSIX sh, `set -eu`): refuse non-macOS/Linux with a clear message; install Bun via `https://bun.sh/install` if absent; require `git` and `gh` (on macOS offer `brew install gh` only if brew exists, otherwise print the instruction); clone or `git pull --ff-only` into `${VICREW_APP:-$HOME/.vicrew/app}`; `bun install --frozen-lockfile`; write an executable `~/.local/bin/vicrew` shim that runs `bun run <app>/src/cli.ts "$@"`; warn if `~/.local/bin` is not on PATH; finally `exec vicrew setup`. Safe to re-run (update + setup). It never reads or prints secrets and never uses `sudo`.
- Later (not in this plan): publish `bun build --compile` binaries on GitHub Releases and let `install.sh` download them.

- [ ] **Step 1: Failing tests:** `runSetup runs steps in the documented order` (fake deps); `runSetup stops at the first failed step and reports its hint`; `runSetup skips office install when Herdr is absent and still succeeds`; `runSetup re-run does not overwrite existing secrets without confirmation`; `install.sh passes shellcheck` and `install.sh with VICREW_APP pointing at a temp dir and a stubbed bun/git/gh on PATH creates the shim and does not touch $HOME outside the temp dir` (run with `HOME` set to a temp dir).
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Manual on a clean temp `HOME`: run the one-liner, expect setup to start and `vicrew doctor` to be reachable. **Step 6: Commit** (ask owner first).

---

## Self-review

- **Spec coverage:** goals 1 (minimal Herdr), 2, 3 (report), 5 (init) and architecture core/adapters/profile are covered; richer Herdr roles/threads (P3), goal 4 (work loop, guard, review adapter), 6 (knowledge) and idle work are intentionally deferred to later plans (P2–P5). Authority model/guard lands in P2 with the first agent that can write.
- **Types:** `Notifier`, `Store`, `Tracker`, `Vcs`, `Runner`, `Profile`, `Report` names are used identically across tasks.
- **Review Focus:** items 1→T4, 2→T8, 3→T8, 4→T6/T9, 5→T9, 6→T8.
