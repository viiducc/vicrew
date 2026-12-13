# vicrew — design

Status: DRAFT, awaiting approval. Date: 2026-12-13. Repo: viiducc/vicrew (private).

## Intent
vicrew is a **generic autonomous dev-crew framework**: AI agents pick up work from any tracker,
finish it end to end, open merge/pull requests, react to automated review without a human pasting
results, learn from what they did, and report to the owner over a chat channel. A human watches
live in Herdr. Value: the owner's time and AI quota are never wasted, and the human is only pulled
in for decisions or approvals.

**vicrew is a framework, not a product for one project.** It was driven by a real first project, but
nothing project-specific (repo names, labels, product names, ticket conventions) may live in this
repository. Each project is a *profile* (config + knowledge + playbooks) kept privately under
`~/.vicrew/<name>/`; `examples/` only holds made-up ones. A second project should need only a new profile.

## Goals
1. **Visualize** agents in Herdr (herdr-office-layout); status via OSC 7501 / `hc`.
2. **Report** to a chat channel (Zalo first): daily report, review results, build status.
3. **Daily report at a configurable time** (case study: 07:00 Asia/Ho_Chi_Minh): yesterday /
   today / blockers; then choose work: new tracker items, else configured *idle work* (docs/specs,
   exploratory testing, knowledge upkeep) so quota is not wasted.
4. **Autonomous work loop** (persisted state machine): claim -> implement -> verify with evidence
   (verification strategy is pluggable per profile, e.g. browser comparison against a reference
   product) -> push work branch -> open MR into the integration branch -> poll review/CI ->
   fix-and-repeat -> terminal state. Never waits for a human to paste results.
5. **Installable**: `vicrew init` guides a dev step by step (create chat bot, paste token, pick
   repos/tracker), validates, installs the service and Herdr layout.
6. **Learning**: after each task the crew writes lessons into a knowledge base (markdown, indexed,
   EKB-style), consults it before the next task, and may propose new skills/rules as a PR for the
   owner to accept. Knowledge is per profile, not baked into core.

## Non-goals
- No model training; "learning" = curated, reviewable knowledge + proposed skills.
- Not a replacement for an existing review bot; vicrew *consumes* review results through an
  adapter. (An existing review bot in a project stays untouched.)
- v1 is local (owner's machine: Playwright sessions, Herdr, local logins). Cloud later.

## Anti-goals
- An agent merging its own MR, pushing to protected branches, or deploying.
- Chat spam (dedupe, daily cap). Runaway loops (per-task round/turn/cost limits -> `blocked`).
- Secrets in git or logs. Project-specific assumptions leaking into core.

## Authority model (generic, configured per profile)
Policy lives in config: `allow` (create/push branches matching `workBranchPattern`, open MR into
`integrationBranch`, comment on own MR/ticket, set claim label) and `deny` (merge, push to
protected branches, deploy, edit global agent config). Enforced by a command-guard hook plus
the host's branch protection, not by prompt alone. Case study approval (owner, 2026-12-13): the
allow/deny set above; the existing review bot keeps its own merge behaviour.

### Rules ship with defaults and grow (owner decision, 2026-12-13)
Guard rules, ticket-selection rules and repo-routing rules work like a skill: vicrew ships a
**default ruleset** (deny merge / protected-branch push / deploy; pick by priority, skip claimed
and done; route by label/title patterns). When the crew meets a case no rule covers (unknown repo
for a ticket, a new risky command, an ambiguous ticket) it **proposes a rule, asks the owner in
chat, and on approval writes the rule into the profile itself** (local file, versioned). Deny
rules can only be loosened by the owner, never by the crew. Branch protection on the host is
recommended as a second layer but is not required for v1.

## Idle and wake-up (owner request, 2026-12-13)
When no work remains the crew **rests**: no model calls, only a cheap event watcher (`adapters/events`,
plain `gh api` polling every 60-90s using ETag/`since` cursors persisted in the store). A change wakes
the matching role and queues work: new or relabelled ticket matching the selection rules, new comment on
a ticket or MR the crew owns, a review verdict or CI status change on the crew's MR, an MR closed or
merged. Events are de-duplicated by cursor, and an event the crew itself caused is ignored. The daily
report time and idle-work fallback also wake it. Webhooks (via a tunnel) are a later optimization behind
the same `EventSource` interface. Herdr shows `idle` while resting and `working` when woken. Built in P2.

## Core vs profile
Core (generic): scheduler, state machine, state store, adapter interfaces, agent runner, command
guard, knowledge engine, reporter, CLI. Profile (per project): `vicrew.config.json`, ticket
selection + routing rules, verification playbooks, idle-work list, report templates/language,
knowledge seed.

## Architecture (each behind an interface; swap to migrate languages/tools later)
- `core/`: scheduler, ticket state machine, SQLite store.
- `adapters/tracker` (case study: GitHub issues/project), `adapters/vcs` (GitHub PRs via `gh`),
  `adapters/review` (reads review verdicts; configurable comment marker + verdict patterns),
  `adapters/notify` (Zalo; later Telegram/Slack), `adapters/agent` (`claude -p` in a per-ticket git
  worktree with budgets and guard), `adapters/visual` (Herdr emitter + layout installer).
- `knowledge/`: engine (index, retrieve, write-back, propose-skill PR).
- `cli`: `init | doctor | run | report | status | learn`.
- Roles shown as office people: lead, dev, qa, docs, reporter (labels/panes for role runs).

## Work-item flow
claim -> retrieve knowledge -> worktree -> implement -> project checks -> verify with evidence
(profile playbook) -> push work branch -> open MR (summary + verification result as text) ->
poll review -> fix rounds (max N) -> terminal: `merged` (by the reviewer bot/human) = done;
`needs-human` or `blocked` = report and wait. Agent never merges.

## Constraints
- TypeScript on Bun + Biome (owner decision; Go considered, migrate later if needed). Thin glue
  scripts may stay bash. Host: GitHub via `gh` first. Herdr desktop not installed yet on the
  owner's Mac; emitter has a stub until then.
- Global owner rule: no commit/push/`gh` writes without permission; the authority model is the
  standing permission for vicrew-spawned agents only.

## Approaches considered
A bash wrapper (does not scale for state machine) · B rewrite everything incl. existing review bot
(risky) · C cloud routines (no local browser/Herdr). **Chosen: new TypeScript/Bun orchestrator,
existing bots untouched, integrated through adapters.**

## Builder calls (my defaults, all configurable)
- One launchd daemon with internal scheduler; daily report catches up if its time was missed. One
  work item at a time in v1, one worktree each.
- Defaults: 5 fix rounds, 40 turns per round, optional USD cap if the CLI reports cost, 20 chat
  messages/day. On quota/rate-limit: pause and resume.
- **Local-first learning (owner decision):** knowledge, SRS docs and proposed skills/rules are
  written to a local directory only (`~/.vicrew/<profile>/`), nothing is pushed or PR'd in v1.
  Publishing them to a repo is a later, explicit step once the owner judges them stable.
- Chat v1 is one-way (send); replies come via Herdr thread or tracker comment. Inbound later.
- Herdr emitter interface with stub; real wiring after install.
- Evidence stored locally per item and sent to chat; MR body carries text results (`gh` cannot
  upload images).
- Config and interfaces multi-project from day one; `init` minimal in P0.

## Left to the builder
State-store schema, polling intervals, directory naming, message formats, wizard UX, idle-work
prioritization, per-adapter test strategy.

## Phasing
P0 skeleton + config schema + notify adapter + `init`/`doctor` · P1 daily report + minimal Herdr visibility (state emitter, office layout installer) · P2 work loop
for one repo · P3 Herdr roles/threads · P4 knowledge/learning · P5 more repos/trackers/idle modes.

## Reference profile (generic)
A profile names: the tracker repo and its labels (claim label, done label, priority labels), the code
repos and integration branch, the review bot's comment marker and verdict patterns, the chat channel,
the verification playbook (for example browser comparison against a reference product with a logged-in
profile that never enters git), idle-work list, and routing seeds (ticket pattern -> repo). Review verdicts
map to ticket states: merged = done; blocking verdict = fix round; needs-human or not mergeable =
resolve conflicts or `blocked`. See `examples/shop/` for a made-up profile.

## Security gate for merge requests
Optional and chosen during setup (`security.mode`: off | local | ci | both; `security.tools`: gitleaks, trivy,
semgrep, mobsfscan; `security.failOn`: critical | high | medium | low). The work loop (P2) runs the local scan
after tests and before opening an MR; a blocking or incomplete scan means fix first, never open the MR silently.
CI mode generates a GitHub Actions workflow with only the chosen tools, written on request and never committed
automatically. Findings are normalized to one shape and never carry secret values. A missing or crashed tool is
"incomplete", not a pass. Delivered now: `vicrew scan` and `--ci-init`; the work-loop hook comes with P2.

## Delivered in the P2 pass (status)
Command guard with wrapper and `git -C` normalization; review-verdict classifier (marker + configurable patterns,
stale-verdict detection); pure `decide()` work-loop policy; cheap read-only watcher (fingerprint of ticket and MR
updates, no model calls while idle); orchestrator `runWorkTick` (claim, worktree, implement, checks run by the
crew, scan, MR, wait, fix rounds, escalate, complete, lesson); `ClaudeWorker` with a narrow tool allowlist;
markdown + FTS5 knowledge store; Herdr role states (planner, coder, tester, reviewer). Off by default; verified with
fakes. Not yet verified against a live repo or a live `claude -p` run. Open items: daemon inside Herdr (P3),
idle-work activities, grapheme-safe message splitting, profile-timezone daily cap.

## Explicit automation scope and reviewer verdicts (owner decisions)
- Setup must ask, per automatic feature, which repos it applies to and what it may do automatically, and print a summary
  to confirm. A profile that enables the reviewer or the work loop without naming repos is invalid (no implicit "all").
  Backlog is protected (`reviewer.since`), per-pass and per-day limits exist, tickets need a label unless `any` is typed.
- The reviewer has exactly two verdicts, pass or block merge, and always reviews the whole change (chunked), however big.
  Conflicts block. If the model is unavailable no verdict is invented; the owner is alerted.

## QA / verification stage
Between project checks + security scan and opening an MR: `verify.runs` (commands run in the worktree), optional
`verify.compare` (reference vs ours as JSON, tolerance-based), evidence copied out of the worktree with a `report.md`.
Fail blocks the MR and feeds the failure back to the worker (2 fixes, then escalate). Off means off, never pass.
The framework is generic; project-specific browser scripts live in the project's repo or profile.
