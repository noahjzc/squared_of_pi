# Harbor Containerized Benchmarks (`pi` + `deepseek/deepseek-flash`)

Harbor (`harbor-framework/harbor`) runs containerized benchmarks (Terminal-Bench, SWE-bench Verified, SWE-bench Pro) locally on Docker using Harbor's built-in `pi` agent (`@earendil-works/pi-coding-agent`).

## Verified Local Environment

- **Docker:** Docker Desktop `29.9.2` (`aarch64`) — verify daemon with `docker info`.
- **uv:** `0.14.0` (`brew install uv`).
- **Harbor:** `0.31.0` (`uv tool install harbor`).

## How Auth, Model & Proxy Resolution Work

- Harbor's built-in `pi` agent (`harbor/agents/installed/pi.py`) installs `@earendil-works/pi-coding-agent` inside each task container and invokes it with `--provider deepseek --model deepseek-flash`.
- Harbor's `deepseek` provider automatically reads `DEEPSEEK_API_KEY` from `--env-file /Users/noahji/workspace/code/mine/squared_of_pi/apps/server/.env` (never pass or log secrets on the command line).
- **Proxy overlay (`packages/eval/harbor-proxy.compose.yaml`):** When the host runs a local proxy (`http://127.0.0.1:1082`) with Fake-IP DNS, Docker Desktop's embedded DNS can fail inside Harbor compose networks during `agent_setup` (`nvm`/`npm`) and `verifier` (`uv`/`astral.sh`). Passing `--extra-docker-compose /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/harbor-proxy.compose.yaml` injects `HTTP_PROXY`/`HTTPS_PROXY=http://host.docker.internal:1082`, `NO_PROXY`, and `NODE_USE_ENV_PROXY=1` into the `main` service across all phases (`agent_setup`, `agent_execution`, `verifier`).
- Job outputs and trajectories are written under `packages/eval/jobs/` (gitignored).

## Available Heavy Datasets (Verified via `harbor dataset list --limit 100 --json`)

| Dataset | Tasks | Description |
| --- | ---: | --- |
| `terminal-bench/terminal-bench-2` | 89 | Terminal-Bench 2.0 (official) |
| `terminal-bench/terminal-bench-2-1` | 89 | Terminal-Bench 2.1 |
| `terminal-bench/terminal-bench-cpu-only` | 63 | Terminal-Bench CPU-only subset |
| `swe-bench/swe-bench-verified` | 500 | SWE-bench Verified |
| `scale-ai/swe-bench-pro` | 731 | SWE-bench Pro |

## Commands

### 1-Task Smoke Test (Terminal-Bench 2.0)

```bash
harbor run \
  -d terminal-bench/terminal-bench-2 \
  -a pi \
  -m deepseek/deepseek-flash \
  -l 1 \
  -n 1 \
  --env-file /Users/noahji/workspace/code/mine/squared_of_pi/apps/server/.env \
  --extra-docker-compose /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/harbor-proxy.compose.yaml \
  -o /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/jobs \
  --job-name tb2-smoke
```

### 5-Task Baseline (Terminal-Bench 2.0)

```bash
harbor run \
  -d terminal-bench/terminal-bench-2 \
  -a pi \
  -m deepseek/deepseek-flash \
  -l 5 \
  -n 2 \
  --env-file /Users/noahji/workspace/code/mine/squared_of_pi/apps/server/.env \
  --extra-docker-compose /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/harbor-proxy.compose.yaml \
  -o /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/jobs \
  --job-name tb2-baseline-5
```

### Inspecting Results

- Job summary JSON: `packages/eval/jobs/<job-name>/result.json`
- Per-task verifier output & Pi trajectory: `packages/eval/jobs/<job-name>/<trial>/`
- Interactive viewer: `harbor view /Users/noahji/workspace/code/mine/squared_of_pi/packages/eval/jobs/<job-name>`
