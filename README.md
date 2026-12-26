# Squared of Pi

A minimal, extensible Web Coding Agent built on top of [`@earendil-works/pi-coding-agent`](https://github.com/earendil-works/pi), React 19, Base UI, Tailwind CSS, and `prompt-kit`.

## Structure

- `apps/server` — Local Hono + Pi SDK backend (`127.0.0.1:3001`) with SSE streaming, JSONL session persistence, compaction, and workspace switching
- `apps/web` — React + Vite + Base UI + Tailwind + `prompt-kit` frontend (`localhost:5173`)
- `packages/shared` — Shared TypeScript protocol types

## Getting Started

1. Configure your API key in `apps/server/.env`:

```bash
cp apps/server/.env.example apps/server/.env
# Fill in DEEPSEEK_API_KEY (or set PI_PROVIDER / PI_MODEL)
```

2. Install dependencies and start both services:

```bash
pnpm install
pnpm dev:server
pnpm dev:web
```
