## TDD Delivery Audit Checklist
- **Test quality**: Confirm tests cover the Spec's core requirements and edge cases (reject vacuous assertions or over-mocked tests that cannot fail on regressions).
- **Diff hygiene**: Inspect the complete `git diff` for scope creep, unintended file edits, debug leftovers, or leaked secrets.
- **Independent execution**: Re-run the Spec's verification commands (unit tests + typecheck/build) yourself.
  - If all checks pass cleanly, post `[verified]` with exact command outputs to `@orchestrator`.
  - If any defect or gap is found, route concrete `file:line` findings and reproduction steps directly to `@coder`.
