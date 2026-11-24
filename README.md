# BoltaBiz

**स्टॉक बोलिए, हिसाब मिलाइए। · Speak your stock. Reconcile your business.**

BoltaBiz is a voice-first business management app for Indian grain and pulses wholesalers and
kirana stores. Owners dictate sales, purchases, payments and physical stock counts in
Hindi/Hinglish using [Wispr Flow](https://wisprflow.ai). BoltaBiz extracts the transaction with
AI, shows a validated preview, and only after the user confirms does it post the stock movement
and the money/udhaar entry together.

Built for the _India Runs on Voice_ hackathon by Wispr.

> **Status:** Phase 1 (database schema and core business foundation) complete. See [docs/ROADMAP.md](docs/ROADMAP.md).

## How voice input works

Wispr Flow is a system-level dictation app: the user speaks, and Wispr Flow types the text into
whichever text field is focused. BoltaBiz relies on **nothing else**. There is no Wispr SDK,
webhook or private API in this codebase. Our input fields are ordinary text areas, and the backend
accepts plain text, so typing works just as well (useful for development and testing).

## Core principles

- **AI extracts, code decides.** Gemini only turns text into a structured draft. All quantities,
  unit conversions, amounts, balances and stock changes are calculated by deterministic backend
  services.
- **Nothing is saved without confirmation.** AI drafts are shown as a preview and are posted only
  when the user confirms.
- **Stock and money move together.** A sale's stock movement and its ledger entry are written in
  one Prisma transaction.
- **History is never deleted.** Posted records are corrected by reversal (void), not deletion.
- **Negative stock is blocked** by default. An owner can override it, and must record a reason.

## Tech stack

| Layer    | Choice                                                 |
| -------- | ------------------------------------------------------ |
| Frontend | React 19, TypeScript, Vite, Tailwind CSS 4             |
| Backend  | Node.js 22, Express 5, TypeScript, Zod, pino           |
| Database | PostgreSQL 16 (Docker Compose locally), Prisma 7       |
| AI       | Google Gemini API (server-side only, Phase 2)          |
| Voice    | Wispr Flow (OS-level dictation into our text fields)   |
| Tooling  | pnpm workspaces, ESLint (type-aware), Prettier, Vitest |

## Repository layout

```
.
├── apps/
│   ├── api/                  # Express API
│   │   ├── prisma/           # schema.prisma, migrations (Phase 1+)
│   │   ├── prisma.config.ts  # Prisma CLI config (reads the root .env)
│   │   ├── src/
│   │   │   ├── config/       # env validation (zod)
│   │   │   ├── lib/          # prisma client, logger, AppError
│   │   │   ├── middleware/   # error handler, request validation
│   │   │   ├── modules/      # one folder per feature (health, items, godowns, …)
│   │   │   ├── app.ts        # express app factory (dependency-injected)
│   │   │   └── server.ts     # process entry, graceful shutdown
│   │   └── test/
│   └── web/                  # React app
│       └── src/
│           ├── api/          # typed fetch client
│           ├── app/          # app shell
│           └── lib/i18n/     # Hindi-first messages + English toggle
├── packages/
│   └── shared/               # zod schemas & types shared by api and web
├── docker/postgres/init/     # first-boot SQL (pg_trgm, test database)
├── docker-compose.yml
└── .env.example
```

## Getting started

### Prerequisites

- Node.js **22.12+** (`nvm use` reads `.nvmrc`)
- pnpm **10** (`corepack enable` installs the version pinned in `package.json`)
- Docker with Docker Compose

### Setup

```bash
cp .env.example .env
```

```bash
pnpm install
```

```bash
pnpm db:up
```

```bash
pnpm db:migrate
```

```bash
pnpm db:seed
```

```bash
pnpm dev
```

`pnpm db:seed` **wipes** the local database and loads the demo business _Annapurna Grain
Traders_: two godowns, six products with product-specific bag sizes, seven parties with opening
udhaar, and a few sample purchases, sales, payments and a godown transfer. It refuses to run when
`NODE_ENV=production`.

- Web: http://localhost:5173 (Hindi by default; use the **English** button to switch)
- API: http://localhost:4000/api/v1/health

The web dev server proxies `/api` to the API, so the browser only talks to one origin.

## Scripts (run from the repo root)

| Command            | What it does                                              |
| ------------------ | --------------------------------------------------------- |
| `pnpm dev`         | Runs the API (watch mode) and the web app together        |
| `pnpm build`       | Builds `shared`, `api` and `web`                          |
| `pnpm check`       | Format check, lint, typecheck and tests (run before a PR) |
| `pnpm test`        | Runs all Vitest suites (integration tests need `db:up`)   |
| `pnpm lint`        | ESLint with type-aware rules                              |
| `pnpm format`      | Formats the repo with Prettier                            |
| `pnpm typecheck`   | `tsc --noEmit` in every workspace                         |
| `pnpm db:up`       | Starts PostgreSQL and waits until it is healthy           |
| `pnpm db:down`     | Stops PostgreSQL (data is kept in the `pgdata` volume)    |
| `pnpm db:migrate`  | Creates/applies migrations and regenerates the client     |
| `pnpm db:seed`     | Wipes local data and loads the demo business              |
| `pnpm db:reset`    | Drops the local DB, re-applies migrations, re-seeds       |
| `pnpm db:generate` | Regenerates the Prisma client                             |
| `pnpm db:studio`   | Opens Prisma Studio                                       |

## Data model and rules

Schema: [`apps/api/prisma/schema.prisma`](apps/api/prisma/schema.prisma).

- **Units are per product.** `Unit` is just a name (kg, quintal, bori, katta). Its size lives in
  `ItemUnit`, so a bori of chana (40 kg) and a bori of cheeni (50 kg) can differ. Stock is stored
  in each item's base unit; the unit the user spoke is kept on the transaction line.
- **One posting engine.** `apps/api/src/modules/posting/posting.service.ts` is the only code that
  changes stock or money. A transaction, its lines, stock movements, ledger entries and cached
  balances are written in one Prisma transaction. The calculations themselves are pure functions
  in `apps/api/src/domain/`.
- **Decimals only.** Quantities are `Decimal(14,3)`, money is `Decimal(14,2)`; arithmetic uses
  decimal.js and inputs travel as strings.
- **Negative stock is blocked** per godown with an atomic conditional update. An owner may
  override with a reason, which is recorded on the transaction.
- **History is append-only.** Database triggers reject UPDATE/DELETE on stock movements, ledger
  entries and transaction lines, DELETE on transactions, and edits to a posted transaction's
  amounts. Corrections are made by voiding, which appends reversal rows.
- **Business scoping.** Every business table has `businessId`, and cross-references use composite
  `(businessId, id)` foreign keys, so the database rejects links between businesses.
- **Sign conventions.** Stock movement: + in, − out. Party balance and ledger: + the party owes
  us (udhaar), − we owe the party.

## Tests

- `apps/api/test/unit`: unit conversion, posting calculations, stock projection (no database).
- `apps/api/test/integration`: posting, constraints, triggers, concurrency and the seed, against
  the separate `TEST_DATABASE_URL` database, which is migrated automatically and wiped between
  tests. Never point it at your development database.

## Environment variables

All configuration lives in a single `.env` at the repo root, used by Docker Compose, the API and
the Prisma CLI. The API validates it at startup and exits with a clear message (variable names
only, never values) if anything is wrong. See [`.env.example`](.env.example) for every variable.

Secrets such as `GEMINI_API_KEY` and `JWT_SECRET` are read only by the API and are never sent to
the browser.

## API conventions

- Base path: `/api/v1`
- Success: `{ "data": … }`
- Failure: `{ "error": { "code", "message", "details?", "requestId" } }`, with stable codes defined
  in `packages/shared/src/api.ts`
- Every response carries an `x-request-id` header for tracing in the logs.

## Troubleshooting

- **Port 5432 already in use:** set `POSTGRES_PORT=5433` in `.env` and change the port in
  `DATABASE_URL` to match.
- **Init SQL did not run:** scripts in `docker/postgres/init` only run on an empty volume. Reset
  local data with `docker compose down -v` (this deletes your local database) and run
  `pnpm db:up` again.
- **API exits with "Invalid environment configuration":** compare your `.env` with `.env.example`.
