<p align="center"><img src="assets/logo.svg" width="120" alt="vicrew logo"></p>

# vicrew

An autonomous AI dev crew. It picks up tickets, ships merge requests, reacts to automated
review on its own, learns from every task, and reports to you on chat. You watch the whole crew
work live in [Herdr](https://herdr.dev) as an office of little agents.

<p align="center"><img src="docs/media/vicrew-crew.gif" width="760" alt="Herdr Office showing 11 vicrew agents: working at desks, needing approval, resting on the sofa"></p>

<p align="center"><sub>Eleven agents in <a href="https://herdr.dev">Herdr</a> using the <a href="https://github.com/michaellandi/herdr-office-layout">herdr-office-layout</a> (MIT) by michaellandi. Each agent reports <code>working / blocked / done</code> through Herdr's OSC 7501 status protocol, the same mechanism vicrew will use. Demo agents are scripted.</sub></p>

> Status: **P0–P2 + knowledge built** — daily report and message templates, guided setup, background service (macOS and Linux), security scanning, and the autonomous work loop (ticket → MR → review → fix), command guard, idle wake-up and a local knowledge base. The work loop is **off by default** and has been tested with fakes, not yet against a live repo. **Next:** running the daemon inside Herdr (P3), more idle modes and trackers (P5). See `docs/superpowers/`.

## What it does
- **Daily report** at a set time (default 07:00): yesterday / today / blockers, sent to Zalo, Discord or both.
- **Autonomous work loop**: claim ticket → implement → verify with evidence → open MR → poll review → fix → repeat. Never waits for you to paste results. Never merges.
- **Idle work**: when the tracker is empty it writes specs, tests features, and updates its knowledge so no quota is wasted.
- **Security gate on every MR** (optional, you choose in setup): scans for leaked secrets, vulnerable dependencies, code flaws and mobile-app issues with [gitleaks](https://github.com/gitleaks/gitleaks), [trivy](https://github.com/aquasecurity/trivy), [semgrep](https://github.com/semgrep/semgrep) and [mobsfscan](https://github.com/MobSF/mobsfscan), locally and/or in CI. See [Security scanning](#security-scanning).
- **Learns**: lessons are saved as markdown notes (local-first) and consulted before the next task.
- **Visible in Herdr**: agents report `working / blocked / done` and show up in the
  [herdr-office-layout](https://github.com/michaellandi/herdr-office-layout).
- **Project-agnostic**: core knows nothing about your project. A *profile* (config + rules +
  playbooks) adapts it. The repo ships a made-up example in `examples/shop/`; real projects keep their profile privately under `~/.vicrew/<name>/`.

## Install (one command, planned)
Needs macOS or Linux, `git`, `curl` and a logged-in `gh`. The installer adds Bun if missing (on Linux that needs `unzip`), installs `vicrew`, then runs a
guided setup (chat bot, repos, Herdr office, background service).

```bash
# while the repo is private (uses your logged-in gh)
gh api repos/viiducc/vicrew/contents/install.sh --jq .content | base64 -d | bash

# once public
curl -fsSL https://raw.githubusercontent.com/viiducc/vicrew/main/install.sh | bash
```

Then everyday commands: `vicrew status`, `vicrew doctor`, `vicrew access`, `vicrew channel`, `vicrew report --now`, `vicrew events`, `vicrew reminders`, `vicrew scan`, `vicrew service`, `vicrew export`, `vicrew import`, `vicrew office install`.

### From source (contributors)
```bash
bun install
bun run src/cli.ts setup
```

## Background service and moving to another machine
- `vicrew service install` runs a profile in the background: launchd on macOS, a systemd user service on Linux. It says so only when the tokens are there and the daemon keeps running. `vicrew service remove` stops it; the profile stays. On Linux it also runs while you are logged out; if that needs more rights, the command to run is printed. Log in as the user itself (ssh), not through `su` or `sudo`.
- `vicrew export [--out <file>]` writes one file with the config, state, memory and lessons. It works while the daemon runs, so it also serves as a backup. An existing file is never overwritten. Bot tokens are left out; `--with-secrets` adds them **unencrypted**.
- `vicrew import <file> [--profile <name>]` puts it back as a new profile and starts nothing. It asks where the checkouts are now and lists what is left: logging in to `gh` and `claude`, tokens, the check and the start. A profile that exists is never replaced.
- A ticket whose PR is open goes on from its pushed branch. Work that was never pushed starts again.
- **Run a profile on one machine at a time.** Two would split the chat messages and could answer twice. The standby machine only holds the file, or an imported profile that is not started.

## Work loop (off by default)
Turn it on per profile with `"work": { "enabled": true, ... }` (see `examples/shop/`). Each poll (default 120 s) is a cheap `gh` read with no model call; the crew only wakes when a ticket, comment or MR changes.

1. **Pick** the next unclaimed ticket (P1 first), claim it with your claim label, branch `bot/<ticket>-<slug>` from the integration branch in a separate git worktree.
2. **Implement** with `claude -p` (narrow tool allowlist: edit files, `git add/commit`, test runners; no push, merge, `gh` or deploy).
3. **Check**: your `work.checks` commands run in the worktree (the crew runs them itself and does not take the model's word), then the security scan.
4. **Open an MR** into the integration branch and tell you in chat.
5. **Wait and react**: the review bot's verdict is read from the MR comments (`work.review.marker` and patterns, language-agnostic). Blocked → a fix round (max `maxFixRounds`, then it hands the ticket to you). Needs a human, conflicts it cannot fix, or a closed MR → it tells you and moves on. Merged by you → label `done`, notify. After a job that was given up or needed a fix, it proposes a lesson (see [Memory and lessons](#memory-and-lessons)).

Authority is enforced in code (`src/core/guard.ts` and `src/core/access.ts`) on every command the loop itself runs: it can push only `bot/*` branches, open MRs only into the integration branch, comment and set its own labels, and only in repos you gave that level (see [Repo permissions](#repo-permissions)). It can never merge, push `develop`/`staging`/`master`/`main`, deploy, publish, or edit your global `CLAUDE.md`; attempts are refused and logged as `guard_denied`. Add your own rules with `work.extraDeny` (regexes). The guard also strips `git -C`, `env`, `nohup` and shell wrappers before judging.

Run one tick by hand with `vicrew work`. The three best matching lessons and everything you told it to remember go into the prompt of each new task.

## Memory and lessons
**Memory** is what you tell the bot, in any chat (needs `"chat": { "enabled": true }`):

| You send | What happens |
|---|---|
| `remember: PRs are written in English` (or `nhớ: ...`) | stored as `M1` |
| `forget M1` (or `quên M1`) | removed |
| `memory` (or `bộ nhớ`) | shows all of it |

It is used in every answer and every ticket, so it is short: 2,200 characters in all, 300 each. When it is full, you choose what goes. It is a plain file, `~/.vicrew/<profile>/MEMORY.md`, which you may edit. Only you write it: comments and tickets never do. Texts that look like a token are refused. The worker is told to keep it private. What it quotes word for word (three words or more) is taken out of the MR text, and a branch whose code or commits quote it is not pushed but handed to you. Other words for the same thing are not caught, so do not store secrets there. These commands work at any time, also while a reply is awaited, and use no model.

**Lessons** come from work that went wrong. After a ticket that was given up, or that needed a fix after a review or check, the bot drafts one rule and asks you: keep it, keep it in your own words, or ignore it. Nothing is stored without your answer. Kept ones land in `~/.vicrew/<profile>/knowledge/` as markdown (Situation, Lesson, Evidence) with a rebuildable SQLite FTS5 index. Delete a file to drop a lesson; the index follows at the next start. Both stay on your machine, but go to Claude as part of prompts. **Upgrade note:** earlier versions stored a summary of every finished ticket without asking. Those files are no longer used. To keep one, add the line `accepted: true` at its top, next to `title:`; the same goes for a lesson you write by hand.

## Reminders (off by default)
```json
"reminders": { "enabled": true, "time": "09:00", "repos": ["acme/shop-web"] }
```

- **Once a day**, after `time`: open PRs without any activity for `prIdleHours` (48), and tickets labelled `urgentLabel` (`P1`) that nobody has after `urgentHours` (24). Drafts, assigned tickets and claimed tickets are left out; a ticket the crew gave up on is named although it keeps the claim label. The same item comes again after `againDays` (3) if nothing changed.
- **Within `pollSeconds`** (600): an open PR whose checks failed, once per commit.
- Nothing new means no message. No model is used and nothing is written to GitHub. `repos` picks the code repos (default: all of `vcs.repos`); tickets come from the tracker. Messages count for `notify.dailyCap`.
- `vicrew reminders` prints what a first look would tell now, and sends nothing. Restart the background service after changing the settings.

## Repo permissions
Your GitHub account may reach many repos. vicrew keeps its own limit per repo, in the profile's `access` table. A repo not listed is `read`.

| Level | What vicrew may do there |
|---|---|
| `read` | look only, for context (default) |
| `comment` | read, plus comments, reviews and its own labels |
| `write` | comment, plus `bot/*` branches and PRs |

- **Setup** asks for a level per repo (the tracker first, then each code repo once) and shows the result for you to confirm. The reviewer is offered only for repos at `comment` or above, auto-merge and the work loop only for `write` repos. The work loop also needs `comment` on the tracker. The work-loop questions include the logins of outside review bots to trust.
- **`vicrew access`** shows the levels; `vicrew access set <owner/repo> <level>` changes one. `vicrew doctor` checks them too.
- **Old profiles** without `access` keep working. Levels are derived: `work.repos` and `reviewer.autoMergeRepos` are `write`, `reviewer.repos` and the tracker are `comment`, the rest are `read`. The highest level wins. Run `vicrew access set` to pin them.
- **Trusted reviewers:** the work loop reads review verdicts only from vicrew's own account and the logins in `work.review.authors` (compared without case and without a `[bot]` suffix). **Upgrade note:** if your profile relies on an outside review bot, add its login to `work.review.authors`, or its verdicts are ignored.
- **Writes** are accepted only as direct `gh` or `git push` commands that name the repo (`--repo`/`-R`, the API path, or a named remote). The repo is never guessed from the current directory or `GH_REPO`. If the target cannot be determined, the write is refused and logged as `guard_denied`. Push URLs may be HTTPS or SSH on github.com, `ssh.github.com`, a dotless SSH alias (`work:owner/repo.git`), or `github.com-<word>`; `git://`, GitHub Enterprise and other dotted aliases are refused. If a repo is renamed on GitHub, update its name in the profile or the remote. A push must also carry `--no-recurse-submodules`, as the loop's own pushes do, so submodules are never pushed along. A check in `work.checks` that writes to GitHub through a script line, wrapper, launcher (`npx gh ...`) or URL is refused too, and so are `git subtree push`, `git lfs push` and `git rebase --exec` or `git submodule foreach` running gh or git push.
- **Upgrade note, check commands:** a command in `work.checks` or `verify` that mentions `gh` or `git` inside a `bash -c` line using `$(...)`, `if`, `source` or redirection to a file is now refused, because it cannot be judged. Put those lines in a script file and run that (`bash scripts/check.sh`). `vicrew doctor` lists every command that would be refused, without running it.
- **Forks:** PRs from forks are never treated as the crew's own. The reviewer can comment on them with `only: "all"` but never approves or merges them.
- **When a write is refused** in the middle of a ticket, you are told and that ticket is handed over.
- **Limit:** the guard stops vicrew's own mistakes. It is not a sandbox for programs you configure: project scripts the worker runs (`bun run`, `npm run`) are not checked, so keep their credentials narrow. The worker reads the ticket's text, which others may have written; it is told to treat it as a description only, and has no web access of its own.

## Chat about GitHub activity (off by default)
Turn it on in `vicrew setup` or with `"events": { "enabled": true }`. Every 2 minutes vicrew reads new tickets, comments, inline review comments and reviews, and sends a short message:

```
💬 Discount on checkout
lan commented · shop-web #42

The total is wrong with a discount code.

👉 To do:
• Fix it before merging

https://github.com/acme/shop-web/pull/42
```

- **Only reading.** Collecting works for repos at any level, `read` included, and never writes to GitHub or starts work by itself. `events.repos` limits it; without it, the tracker and every code repo are watched.
- **What you hear about:** anything new from the moment you turn it on. Edits are ignored. Left out: comments by vicrew's own account (new tickets from it are told), other bots unless they are in `work.review.authors` or carry `work.review.marker`, logins in `events.ignoreAuthors`, and empty "commented" reviews.
- **Not too many:** what happens on one ticket or PR within a minute is one message. After `events.dailyCap` messages in a day (default 30 with Zalo, 100 without; separate from `notify.dailyCap`), when more than 10 tickets and PRs have news at once, or when a message keeps failing, you get one digest at most every hour.
- **Privacy:** longer comments go to Claude (`events.summaryModel`, default `haiku`, no tools) for the summary, and the summary goes to your chats. If the summary fails you get the start of the comment, marked as an excerpt. For the buttons of a card, the text of its comments stays in the local state for 7 days. It is erased after that, at the latest the next day. With `chat` off it is not kept.
- Run one pass by hand with `vicrew events` while the daemon is stopped; the first pass only marks the start. After changing `events` in the config, restart the background service. A repo you stop watching starts from "now" if you add it again; a daemon that was only stopped catches up.

## Discord: buttons and replies (off by default)
Discord cards have buttons, and you can write to the bot. Connect it in `vicrew setup`, or add it to an existing profile:

```bash
vicrew channel add discord --profile <name>   # guided: create the bot, invite it, send it a code
vicrew channel list --profile <name>
```

It connects out to Discord, so no public address is needed. Turn acting from chat on or off with `"chat": { "enabled": true }`; without it, cards only have a link.

| Button | What it does | Shown when |
|---|---|---|
| Take it | puts the ticket first in the work queue, whatever its label; `maxJobsPerDay` still counts | new ticket in the tracker, work loop on |
| Fix | one more fix round on the crew's own PR with those comments | the crew's PR waits for review and has rounds left |
| Reply | opens a text box and posts your text on that ticket or PR, as written | the repo is `comment` or `write` |
| Ignore | closes the card; nothing is written | always |

- **Writing to the bot:** any message gets an answer in the chat. A reply to a card asks first: post it to GitHub, or ask the bot. Text never reaches GitHub without a tap.
- **Never from chat:** merging, approving, deploying, or writing to a repo you left at `read`. The access table is read again at each tap.
- **Only you:** the Discord account and chat that sent the setup code are heard; everyone else is ignored.
- **Once:** a button works once, and for 7 days. If vicrew stops while posting, it checks GitHub before posting again.
- **Limits:** `chat.maxPerDay` answers a day (default 50), written by `chat.model` (default `sonnet`) without any tools. What you write while vicrew is off is not answered later. A reply to a code review comment becomes a normal comment on the PR.
- **Privacy:** cards and answers go through Discord. Your questions, and the ticket or PR they are about, go to Claude.

## Zalo: replies by number (off by default)
Zalo bots have no buttons, so a card ends with what to type, a number and the short code of the card:

```
Send 1 A7 → Take it
Send 2 A7 <text> → Reply
Send 3 A7 → Ignore
```

| You send | What happens |
|---|---|
| `1 A7` | runs action 1 of card A7 |
| `1` | the same, when only one card of the last 30 minutes is open; otherwise the bot asks which |
| `2 A7` | the bot waits 10 minutes; your next message is posted on that ticket or PR, as written. After a failed post it sends the kept text again |
| `2 A7 I will fix it` | posted at once |
| `0` | cancels the reply being waited for |
| anything else | a question, answered in the chat |

Turn it on with `vicrew channel add zalo --profile <name>` (pairs with a code, then asks), or with `"chat": { "enabled": true }` when the chat is already paired. `chat.enabled` is one switch for every chat. The actions, limits and privacy are those of [Discord](#discord-buttons-and-replies-off-by-default), with these differences:

- **Not posted by surprise:** while a reply is awaited, a number, a code, or a text for another card is not posted; the bot asks. A text that comes after the 10 minutes is shown first, with the choice to post it.
- **No line, no numbers:** a card from a `read` repo, where only ignoring is left, looks as it did before.
- **Quota:** Zalo counts every message the bot sends (3,000 a month on the free plan): event cards (up to `events.dailyCap`), answers (up to `chat.maxPerDay`) and one confirmation per action.
- **May miss messages:** vicrew asks Zalo for new messages, which Zalo recommends for development only. What you send while the machine sleeps may be lost; send it again when no answer comes.
- **One vicrew per bot:** two running at once, or `vicrew channel add zalo` beside a running one, take each other's messages.

## QA and verification with evidence (off by default)
Before an MR is opened, the work loop can **verify the change for real** instead of trusting the model. It is a generic framework: you supply the commands, vicrew runs them, keeps the evidence and enforces the result.

```jsonc
"verify": {
  "enabled": true,
  "runs": [{ "name": "ui", "command": "npx playwright test e2e", "timeoutSec": 900 }],
  "evidenceDir": "vicrew-evidence",   // screenshots, traces, reports your tests write here (inside the worktree)
  "compare": {                         // optional: match a reference product
    "reference": "node qa/reference-values.js",  // prints JSON read from the reference app
    "actual": "node qa/our-values.js",           // prints the same JSON read from ours
    "tolerance": 0, "relativeTolerance": 0
  }
}
```

- **Runs** execute in the worktree with a timeout; every run reports, and one failure fails the stage.
- **Compare**: every key the reference shows must match ours (numbers within `tolerance` or `relativeTolerance`, strings compared trimmed, nested JSON flattened). Unreadable output or a crashing side **fails**: it never passes silently.
- **Evidence** (up to 50 files from `evidenceDir`) plus a `report.md` are copied to `~/.vicrew/<profile>/evidence/<ticket>/`, and the result table goes into the MR description and the chat message (`QA: passed`).
- A failing verification sends the worker back with the failure text (max 2 fixes, then the ticket is handed to you); no MR is opened until it passes. Verification runs only after the project checks and security scan pass.
- With no runs and no comparison the stage is **off**, never a pass. `vicrew setup` asks for this (step 6, only when the work loop is on).
- vicrew does not ship browser tests or know your reference product: you write the Playwright (or other) scripts. Their commands run under the same command guard as everything else.

## Reviewer bot (off by default)
Turn it on in `vicrew setup` (step 6) or with `"reviewer": { "enabled": true, "repos": [...] }`. When an MR appears, or gets a new commit, the reviewer reads the **whole** diff (large diffs are split into chunks and every chunk is reviewed), asks `claude -p` for findings, and posts one comment: a marker, a headline and the findings by severity. There are exactly two verdicts, and **code decides them, not the model**:

| Verdict | When | What happens |
|---|---|---|
| `✅ ĐẠT` / `✅ APPROVED` | nothing at or above `blockOn` (default `medium`) and no merge conflicts | comment, plus `gh pr review --approve` if `approve` is true |
| `⛔ CHẶN MERGE` / `⛔ BLOCK MERGE` | any finding at or above `blockOn`, or the MR has merge conflicts | comment only; the work loop starts a fix round |

If the model cannot be reached after 3 tries, no verdict is invented: you get one alert in chat and that commit is retried when a new one arrives.

**Scope: nothing is automatic until you name it.** `vicrew setup` asks, for each feature, exactly which repos it may touch and what it may act on, then prints a summary and asks you to confirm. In the config this is:

| Setting | Meaning | Default |
|---|---|---|
| `reviewer.repos` | the only repos reviewed (required when enabled; unknown repos are rejected) | none |
| `reviewer.only` | `crew` = only the crew's own `bot/*` MRs, `all` = every open MR | `crew` |
| `reviewer.since` | MRs created before this moment are never touched (setup sets it to "now" so your backlog is left alone) | unset |
| `reviewer.maxPerTick` / `maxPerDay` | review limits per pass and per day | 3 / 20 |
| `reviewer.autoMergeRepos` | the only repos where auto-merge may happen | none |
| `work.repos`, `work.repoPaths` | the only repos the crew writes code in, and their local checkouts | none |
| `work.onlyLabel` | only tickets with this label are picked (setup asks; `any` must be typed to allow every ticket) | asked |
| `work.maxJobsPerDay` | tickets started per day, one at a time | 3 |

Typing `all` for repos is allowed but is echoed loudly (`ALL n repos`). A profile that enables a feature without naming repos fails validation instead of defaulting to everything.

- Drafts and MRs labelled `wip`, `no-auto-merge` or `human-review` (`reviewer.skipLabels`) are skipped. Each commit is reviewed once; polling is a cheap `gh pr list` and the model runs only for new heads. Very large MRs cost one model call per chunk (`reviewer.chunkBytes`, default 60000 characters).
- GitHub refuses to approve your own MR, so when the crew and the reviewer share one account the comment verdict is what counts; the failed approve is logged, nothing breaks.
- **Auto-merge is separate and off** (`"autoMerge": "squash"` plus `autoMergeRepos`; setup makes you type `merge` to confirm). Even then it merges only an approved, conflict-free MR whose base is the integration branch, never a promotion MR (head `develop`/`staging`/`main`), never with `--admin`. The reviewer has its own command allowlist; the crew's work loop still can never merge.
- Put your team's rules in `reviewer.rubric`. The diff is treated as untrusted data and the prompt tells the model to ignore instructions inside it, but a model can still be fooled: keep auto-merge off unless CI and the security scan also gate your repo.
- Run one pass by hand with `vicrew review`.

## Message templates
`vicrew templates` prints every message the crew can send (daily report, MR opened, review passed or blocked, build failed, ticket started/done/blocked, security findings, idle work, weekly summary, alert, GitHub activity) in Vietnamese or English (`--lang en`). All fit the 2000-character limit of Zalo and Discord.

## Security scanning
`vicrew setup` has a guided step (step 5) where you pick **where** to scan and **which tools**. Nothing is on by default.

| Mode | What happens |
|---|---|
| `off` | no scanning (default) |
| `local` | `vicrew scan` runs the chosen tools on your machine before an MR is opened |
| `ci` | `vicrew scan --ci-init --dir <repo>` writes `.github/workflows/vicrew-security.yml` (only your chosen tools) so every MR is scanned |
| `both` | local scan plus CI |

| Tool | Finds | Install |
|---|---|---|
| gitleaks | leaked secrets and keys | `brew install gitleaks` |
| trivy | vulnerable dependencies, secrets, Docker/IaC misconfiguration | `brew install trivy` |
| semgrep | static code analysis | `brew install semgrep` |
| mobsfscan | Android / iOS app code | `pipx install mobsfscan` |

```jsonc
// ~/.vicrew/<profile>/vicrew.config.json
"security": { "mode": "both", "tools": ["gitleaks", "trivy", "semgrep"], "failOn": "high" }
```

- **Proposing it for your project's CI:** `vicrew scan --ci-suggest` checks every code repo in the profile (read-only) and lists those without the security workflow, with the exact next step. The crew then proposes adding it as an MR; it never pushes it without your OK.
- `failOn` (`critical|high|medium|low`) is the severity that blocks the MR.
- A tool that is **not installed or crashed makes the scan "incomplete", never a pass**; `vicrew scan` then exits 1 and prints the install command.
- Secret values are never copied into reports, logs or chat messages (gitleaks runs with `--redact`).
- The generated workflow never overwrites an existing file and is not committed for you. It uses `:latest` images: pin the tags you trust.

## Secrets
- Secrets live only in `~/.vicrew/<profile>/secrets.env` (created with mode `600`, outside any repo). Keys: `ZALO_BOT_TOKEN`, `ZALO_CHAT_ID`, `DISCORD_BOT_TOKEN`, `DISCORD_OWNER_ID`, `DISCORD_CHANNEL_ID`; only the ones of the chats you use are needed.
- `vicrew setup` asks for each bot token once, checks it with the chat service, and writes it only to that file. It is never put in the config, the service file, git, or logs.
- Errors and `vicrew doctor` redact the tokens (Zalo's travels in the URL path) and list missing keys by name, never values.
- `secrets.env` and `.vicrew/` are git-ignored here. Never paste a token into an issue, MR or chat; if one leaks, revoke it in Zalo Bot Creator or the Discord Developer Portal and rerun `vicrew setup`.
- Rotate a token by editing `secrets.env` (or rerun `vicrew setup` and choose to redo the profile).
- The security scan (above) also looks for secrets committed to your code repos, and never prints their values.

## Safety
Agents may push `bot/*` branches and open MRs into the integration branch. They may never merge,
push protected branches, or deploy. Rules ship with defaults and are enforced by a command guard.

## Docs
- Design: `docs/superpowers/specs/2026-12-13-vicrew-design.md`
- Plan P0+P1: `docs/superpowers/plans/2026-12-13-p0-p1-foundation-daily-report.md`

License: MIT
