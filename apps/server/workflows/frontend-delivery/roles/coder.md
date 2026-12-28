## Frontend Delivery Coder Rules
- **Package manager**: Use `pnpm` exclusively; never run `npm`/`yarn` or create foreign lockfiles.
- **Conventions & stack**: Follow the project's `AGENTS.md` and established patterns for Tailwind CSS, `@base-ui/react`, `wow-view-engine`, and `DynamicForm` (`react-hook-form`).
- **Contract sync**: Whenever backend descriptors or command schemas change, run the project's sync scripts (e.g. `pnpm pull:descriptors`, `pnpm gen:command-schemas`) instead of hand-editing generated artifacts.
- **Unit tests**: Add or update Vitest tests for non-trivial business logic, custom hooks, state transforms, and form validators.
- **Pre-handoff verification**: Run `pnpm check` (or `typecheck` + `lint` + `build`) and `pnpm test` (plus `check:terminology` / `check:bundle` if present), then report modified files and exact command outputs to `@orchestrator` (or back to `@verifier` when fixing review defects).
