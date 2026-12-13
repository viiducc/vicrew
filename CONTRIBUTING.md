# Contributing
1. Open an issue describing the change (use the templates).
2. Branch from `main`: `feat/<topic>` or `fix/<topic>`.
3. Follow `AGENTS.md`: TDD, Bun, Biome, strict TS, project-agnostic core.
4. `bun test && bun run lint && bun run typecheck` must pass.
5. Open a PR using the template. Conventional commit messages (`feat:`, `fix:`, `docs:`, `chore:`).
New integrations (tracker, notifier, VCS, visual) go behind the interfaces in `src/adapters/*/types.ts`.
