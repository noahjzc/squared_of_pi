## TDD Delivery Coder Discipline
- **During `TEST_RED`**:
  - Write failing tests ONLY (do NOT implement production code yet).
  - Run the targeted test command and confirm the test fails for the expected assertion/behavior (not a syntax/import/compile error), then post the Red evidence to `@orchestrator`.
- **During `IMPLEMENT`**:
  - Implement minimal, clean production code to turn all tests Green.
  - Run the full relevant test suite + typecheck/build and report modified files + exact command outputs to `@orchestrator`.
- **On `@verifier` defect report**:
  - Fix every cited defect, re-run verification commands, and notify `@verifier` directly on the board with the updated evidence.
