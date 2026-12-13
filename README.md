<p align="center"><img src="assets/logo.svg" width="120" alt="vicrew logo"></p>

# vicrew

An autonomous AI dev crew. It picks up tickets, ships merge requests, reacts to automated
review on its own, learns from every task, and reports to you on chat. You watch the whole crew
work live in [Herdr](https://herdr.dev) as an office of little agents.

> Status: design + plan stage. Nothing is built yet. See `docs/superpowers/`.

## What it does
- **Daily report** at a set time (default 07:00): yesterday / today / blockers, sent to Zalo.
- **Autonomous work loop**: claim ticket → implement → verify with evidence → open MR → poll review → fix → repeat. Never waits for you to paste results. Never merges.
- **Idle work**: when the tracker is empty it writes specs, tests features, and updates its knowledge so no quota is wasted.
- **Learns**: lessons are saved as markdown notes (local-first) and consulted before the next task.
- **Visible in Herdr**: agents report `working / blocked / done` and show up in the
  [herdr-office-layout](https://github.com/michaellandi/herdr-office-layout).
- **Project-agnostic**: core knows nothing about your project. A *profile* (config + rules +
  playbooks) adapts it. First case study: `examples/shop/`.

## Install (one command, planned)
Needs macOS and `git`. The installer adds Bun and `gh` if missing, installs `vicrew`, then runs a
guided setup (Zalo bot, repos, Herdr office, background service).

```bash
# while the repo is private (uses your logged-in gh)
gh api repos/viiducc/vicrew/contents/install.sh --jq .content | base64 -d | bash

# once public
curl -fsSL https://raw.githubusercontent.com/viiducc/vicrew/main/install.sh | bash
```

Then everyday commands: `vicrew status`, `vicrew doctor`, `vicrew report --now`, `vicrew office install`.

### From source (contributors)
```bash
bun install
bun run src/cli.ts setup
```

## Safety
Agents may push `bot/*` branches and open MRs into the integration branch. They may never merge,
push protected branches, or deploy. Rules ship with defaults and are enforced by a command guard.

## Docs
- Design: `docs/superpowers/specs/2026-12-13-vicrew-design.md`
- Plan P0+P1: `docs/superpowers/plans/2026-12-13-p0-p1-foundation-daily-report.md`

License: MIT
