---
name: gitea-gt
description: Use the `gt` CLI via `bash` for Gitea pull requests, CI runs, and issues instead of `tea` or `gh`.
---

# Gitea Operations with `gt`

This repository is hosted on **Gitea**. Always use the `gt` CLI via `bash` for Gitea operations instead of `tea` or `gh`:

- **Pull Requests**:
  - List PRs: `gt pr list`
  - View PR details: `gt pr view <number>`
  - Create PR: `gt pr create --title "<title>" --body "<body>"`
- **CI / Actions Runs**:
  - List recent runs: `gt run list`
- **Issues**:
  - List issues: `gt issue list`

Check `gt --help` or `gt <subcommand> --help` if you need additional flags.
