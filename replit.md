# Workspace

## Overview

pnpm workspace monorepo using TypeScript. Each package manages its own dependencies.

## Stack

- **Monorepo tool**: pnpm workspaces
- **Node.js version**: 24
- **Package manager**: pnpm
- **TypeScript version**: 5.9
- **API framework**: Express 5
- **Database**: PostgreSQL + Drizzle ORM
- **Validation**: Zod (`zod/v4`), `drizzle-zod`
- **API codegen**: Orval (from OpenAPI spec)
- **Build**: esbuild (CJS bundle)
- **Telegram Bot**: Telegraf (Wingo Color Predictor)

## Features

### Wingo Color Predictor Telegram Bot
- 3-level color predictions (Red / Green / Violet)
- Intelligent algorithm: streak analysis, frequency analysis, pattern detection
- Auto win/loss detection when you submit a result
- Per-user prediction history and statistics
- Stored in PostgreSQL via Drizzle ORM

### Bot Commands
- `/predict` — Generate a 3-level prediction
- `/result <number>` — Submit actual Wingo result (0–9), auto-detects win/loss
- `/stats` — View win rate per level and overall
- `/recent` — View last 10 predictions

## Key Commands

- `pnpm run typecheck` — full typecheck across all packages
- `pnpm run build` — typecheck + build all packages
- `pnpm --filter @workspace/api-spec run codegen` — regenerate API hooks and Zod schemas from OpenAPI spec
- `pnpm --filter @workspace/db run push` — push DB schema changes (dev only)
- `pnpm --filter @workspace/api-server run dev` — run API server + bot locally

## DB Tables
- `predictions` — stores all user predictions and their results
- `wingo_results_cache` — caches fetched/submitted Wingo result numbers

See the `pnpm-workspace` skill for workspace structure, TypeScript setup, and package details.
