<p align="center"><img src="assets/logo.svg" width="120" alt="vicrew logo"></p>

# vicrew

An autonomous AI dev crew. It picks up tickets, ships merge requests, reacts to automated
review on its own, learns from every task, and reports to you on chat. You watch the whole crew
work live in [Herdr](https://herdr.dev) as an office of little agents.

<p align="center"><img src="docs/media/vicrew-crew.gif" width="760" alt="Herdr Office showing 11 vicrew agents: working at desks, needing approval, resting on the sofa"></p>

<p align="center"><sub>Eleven agents in <a href="https://herdr.dev">Herdr</a> using the <a href="https://github.com/michaellandi/herdr-office-layout">herdr-office-layout</a> (MIT) by michaellandi. Each agent reports <code>working / blocked / done</code> through Herdr's OSC 7501 status protocol, the same mechanism vicrew will use. Demo agents are scripted.</sub></p>

> Status: **P0+P1 built** — config, Zalo notifier, daily report at your chosen time, guided `vicrew setup`, launchd service, one-command installer, Herdr status + office installer. **Next (P2):** the autonomous work loop, command guard, and event-driven wake-up. See `docs/superpowers/`.

## What it does
- **Daily report** at a set time (default 07:00): yesterday / today / blockers, sent to Zalo.
- **Autonomous work loop**: claim ticket → implement → verify with evidence → open MR → poll review → fix → repeat. Never waits for you to paste results. Never merges.
- **Idle work**: when the tracker is empty it writes specs, tests features, and updates its knowledge so no quota is wasted.
- **Security gate on every MR** (optional, you choose in setup): scans for leaked secrets, vulnerable dependencies, code flaws and mobile-app issues with [gitleaks](https://github.com/gitleaks/gitleaks), [trivy](https://github.com/aquasecurity/trivy), [semgrep](https://github.com/semgrep/semgrep) and [mobsfscan](https://github.com/MobSF/mobsfscan), locally and/or in CI. See [Security scanning](#security-scanning).
- **Learns**: lessons are saved as markdown notes (local-first) and consulted before the next task.
- **Visible in Herdr**: agents report `working / blocked / done` and show up in the
  [herdr-office-layout](https://github.com/michaellandi/herdr-office-layout).
- **Project-agnostic**: core knows nothing about your project. A *profile* (config + rules +
  playbooks) adapts it. The repo ships a made-up example in `examples/shop/`; real projects keep their profile privately under `~/.vicrew/<name>/`.

## Install (one command, planned)
Needs macOS and `git`. The installer adds Bun and `gh` if missing, installs `vicrew`, then runs a
guided setup (Zalo bot, repos, Herdr office, background service).

```bash
# while the repo is private (uses your logged-in gh)
gh api repos/viiducc/vicrew/contents/install.sh --jq .content | base64 -d | bash

# once public
curl -fsSL https://raw.githubusercontent.com/viiducc/vicrew/main/install.sh | bash
```

Then everyday commands: `vicrew status`, `vicrew doctor`, `vicrew report --now`, `vicrew scan`, `vicrew office install`.

### From source (contributors)
```bash
bun install
bun run src/cli.ts setup
```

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
- Secret values are never copied into reports, logs or Zalo messages (gitleaks runs with `--redact`).
- The generated workflow never overwrites an existing file and is not committed for you. It uses `:latest` images: pin the tags you trust.

## Secrets
- Secrets live only in `~/.vicrew/<profile>/secrets.env` (created with mode `600`, outside any repo). Keys: `ZALO_BOT_TOKEN`, `ZALO_CHAT_ID`.
- `vicrew setup` asks for the Zalo Bot Token once, checks it with Zalo, and writes it only to that file. It is never put in the config, the launchd plist, git, or logs.
- Errors and `vicrew doctor` redact the token (it travels in the Zalo URL path) and list missing keys by name, never values.
- `secrets.env` and `.vicrew/` are git-ignored here. Never paste a token into an issue, MR or chat; if one leaks, revoke it in Zalo Bot Creator and rerun `vicrew setup`.
- Rotate a token by editing `secrets.env` (or rerun `vicrew setup` and choose to redo the profile).
- The security scan (above) also looks for secrets committed to your code repos, and never prints their values.

## Safety
Agents may push `bot/*` branches and open MRs into the integration branch. They may never merge,
push protected branches, or deploy. Rules ship with defaults and are enforced by a command guard.

## Docs
- Design: `docs/superpowers/specs/2026-12-13-vicrew-design.md`
- Plan P0+P1: `docs/superpowers/plans/2026-12-13-p0-p1-foundation-daily-report.md`

License: MIT
