# AGENTS.md — rules for AI agents working on vicrew

- Read `docs/superpowers/specs/2026-12-13-vicrew-design.md` and the active plan in `docs/superpowers/plans/` first.
- Stack: Bun + TypeScript (strict) + Biome. Tests: `bun test`. Lint: `bun run lint`. Types: `bun run typecheck`.
- Core (`src/`) must stay project-agnostic: no project-, company- or product-specific names (a test enforces this across the whole repo). Project facts live in a profile under `~/.vicrew/<name>/`; `examples/` holds only generic, made-up ones.
- TDD: write the failing test first. Pure functions for logic; side effects only in adapters.
- Never log or commit tokens. `secrets.env` and `.vicrew/` are git-ignored.
- Never commit/push/open PRs without the owner's explicit permission. Never merge, never push protected branches, never deploy.
- Visualization: report state to Herdr (OSC 7501 via `adapters/visual`) whenever starting/finishing/blocking on work. Herdr layout docs: `~/.config/herdr-app/AGENTS.md` once Herdr is installed.
- Learning is local-first: write notes to `~/.vicrew/<profile>/knowledge/`, do not publish without the owner's go-ahead.
