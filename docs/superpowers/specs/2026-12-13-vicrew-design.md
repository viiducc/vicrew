# vicrew — design

Status: DRAFT, awaiting approval. Date: 2026-12-13. Repo: viiducc/vicrew (private).

## Intent
vicrew is a **generic autonomous dev-crew framework**: AI agents pick up work from any tracker,
finish it end to end, open merge/pull requests, react to automated review without a human pasting
results, learn from what they did, and report to the owner over a chat channel. A human watches
live in Herdr. Value: the owner's time and AI quota are never wasted, and the human is only pulled
in for decisions or approvals.

**shop is the first case study, not the product.** It proves the framework and drives the
requirements, but nothing shop-specific (repo names, labels, a reference product, ticket conventions,
Vietnamese text) may live in core code. It lives in `examples/shop/` as a config + knowledge +
playbooks bundle ("a crew profile"). A second project should need only a new profile.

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
  adapter. (Case study: the existing shop bash review bot stays untouched.)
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

## Case study: shop (`examples/shop/`, profile — not core)
- Tracker: issues of `acme/shop-BA` + project "shop Board". Labels `FE|BE|mobile`,
  `P1-P3`, claim `crew-doing`, done `done`. Code repos: `shop-dealer-app`, `shop-admin`,
  `shop-backend`; integration branch `develop`; work branches `bot/<ticket>`.
- Review: existing bash bot (`~/.shop-review-bot`, launchd). Verdicts in PR comments with marker
  `<!-- shop-review-bot -->`, headlines `ĐẠT | CHẶN MERGE | ĐẠT — CẦN NGƯỜI MERGE | KHÔNG tự
  merge`; it squash-merges `ĐẠT` PRs itself, re-reviews on each new head SHA, skips drafts and
  labels `wip|no-auto-merge|human-review`, does not wait for CI. Mapping: merged = done;
  CHẶN = fix round; CẦN NGƯỜI MERGE/not MERGEABLE = resolve conflicts or `blocked`.
- Notify: existing Zalo bot API (send-only, 2000 chars) as in its `notify.sh`.
- Verification playbook: Playwright against shop web/admin and a reference product using an existing
  logged-in browser profile (path in local config, never in git); compare is functional + side-by-side
  screenshots judged per acceptance criterion.
- Idle work: SRS docs, feature testing, knowledge upkeep.
- Ticket->repo routing and selection: starts from the default ruleset plus shop seed rules
  (`[Dealer]`->dealer-app, `[Admin]`->admin, `BE`->backend); unknown cases are asked and learned.
