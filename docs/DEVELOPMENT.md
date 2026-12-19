# BoltaBiz

**स्टॉक बोलिए, हिसाब मिलाइए। · Speak your stock. Reconcile your business.**

BoltaBiz is a voice-first business management app for Indian grain and pulses wholesalers and
kirana stores. Owners dictate sales, purchases, payments and physical stock counts in
Hindi/Hinglish using [Wispr Flow](https://wisprflow.ai). BoltaBiz extracts the transaction with
AI, shows a validated preview, and only after the user confirms does it post the stock movement
and the money/udhaar entry together.

Built for the _India Runs on Voice_ hackathon by Wispr.

> **Status:** Phase 5 (integration, QA and demo preparation) complete. See [docs/ROADMAP.md](ROADMAP.md).

**Demo documents:** [Windows setup](WINDOWS_SETUP.md) · [5-minute demo script](DEMO_SCRIPT.md)
· [Manual QA checklist](QA_CHECKLIST.md) · [Deployment options](DEPLOYMENT.md)

## How voice input works

```
 speak ──▶ Wispr Flow (on the user's computer) ──types text──▶ BoltaBiz text box
            │                                                    │ "समझें" / Ctrl+Enter
            │ no SDK, no API, no audio reaches BoltaBiz           ▼
            │                                   POST /voice/interpret  (text only)
            │                                                    │
            │      Gemini: text → structured mentions (JSON schema, Zod-validated)
            │      Resolver: mentions → this business's items, units, godowns, parties
            │                 asks questions instead of guessing
            │      Existing preview: stock and udhaar before → after, signed token
            ▼                                                    ▼
                                       user presses "पक्का करें" → POST /transactions
                                       (Idempotency-Key) → posting engine → database
```

**Wispr Flow integration method.** Wispr Flow is a system-wide dictation app: the user holds
Flow's dictation shortcut, speaks, and Flow types the text into whichever text field has focus.
BoltaBiz relies on exactly that and nothing else: there is no Wispr SDK, webhook or private API
in this codebase, and the app never accesses the microphone. The voice screen is an ordinary,
always-enabled `<textarea>` that is focused on load, never auto-submits (Flow may insert line
breaks; Ctrl+Enter or the button submits), and keeps the text editable before it is sent.
Typing works exactly the same, which is how development and tests run.

**Activating Flow on Windows** (also shown on the voice screen, in Hindi and English):

1. Install the Wispr Flow app on the Windows computer and sign in.
2. In Flow's settings, choose the languages you speak (Hindi and English) so Hinglish is written
   correctly.
3. Open BoltaBiz → **बोलकर दर्ज करें**, and click inside the command box.
4. Press and hold Flow's dictation shortcut (shown in the Flow app's settings), speak, release.
5. Check the text, then press **समझें** (or Ctrl+Enter).

The exact shortcut is configured in the Flow app, so BoltaBiz does not hard-code it. Adding product
and party names to Flow's dictionary improves spelling.

**When the AI is slow or unavailable.** Each voice command has a hard time limit
(`GEMINI_TOTAL_TIMEOUT_MS`, 45 s). Timeouts, quota errors and provider overload move on to a
fallback model (`GEMINI_FALLBACK_MODELS`), invalid answers are retried once, and repeating the
same command within 10 minutes reuses the earlier answer instead of spending quota. If all of that
fails the user sees a clear message, and **AI के बिना एंट्री करें** offers the same entry by
hand through the same preview and confirmation.

**What the AI may and may not do.** Gemini (`@google/genai`, model `GEMINI_MODEL`, default
`gemini-3.5-flash`) only turns text into the structured fields in
`packages/shared/src/voice.ts`: intent, party, items, quantities, units, stated bag size, rate,
rate unit, godowns, stated total and payment. Missing information must be `null`; it never
computes a rate or total. A deterministic resolver then matches names to this business's
records, converts units, and asks the user when something is missing, ambiguous, unknown or
not set up (never guessing prices, quantities or names). The result goes through the
**same preview and confirm endpoints** as manual entry; the AI cannot write to the database.
Only product, unit and godown names are sent to Gemini as spelling hints; party names are not.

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
pnpm demo:reset --yes
```

```bash
pnpm dev
```

`pnpm demo:reset --yes` applies migrations, loads the demo business _Annapurna Grain Traders_
(two godowns, six products with product-specific bag sizes, nine parties with opening udhaar, a
few sample purchases, sales, payments and a godown transfer) and verifies that dashboard figures
equal the stored records. It uses `DEMO_DATABASE_URL` if set, otherwise `DATABASE_URL`, and
**refuses to run** if that database holds any business other than the demo one, or when
`NODE_ENV=production`. Run it any time to get back to the same starting point.

For the demo itself, `pnpm demo:start` builds everything and serves app and API together at
http://localhost:4000 (see [docs/WINDOWS_SETUP.md](WINDOWS_SETUP.md)).

- Web: http://localhost:5173 (Hindi by default; use the **English** button to switch)
- API: http://localhost:4000/api/v1/health

The web dev server proxies `/api` to the API, so the browser only talks to one origin.

## Using the web app

Open http://localhost:5173 and pick a demo account (owner `9000000001`), or log in with a phone
number and password (production; see [Deployment](DEPLOYMENT.md#first-owner-and-logins)).
The interface is Hindi-first; the **English** button switches language and is remembered on that
device.

- **डैशबोर्ड**: today's sales, purchases, money in/out by mode, total udhaar and payables,
  stock by godown, recent transactions.
- **बोलकर दर्ज करें**: dictate with Wispr Flow (or type), answer any questions, check the
  preview, then **पक्का करें** (confirm), **बदलें** (edit and preview again) or cancel.
  - **Several steps in one command** ("Ramesh se 5 bori chana kharida, 3 G2 mein 2 G1 mein,
    1 bori Advik ko becha … kitna profit hua?"): one plan with every step, godown splits that must
    add up, stated bag sizes used for stock _and_ price, new parties proposed (created only on
    confirm), stock and udhaar projected step by step, and a summary with revenue, cost of goods
    sold, gross profit, cash and udhaar kept apart. **सब पक्का करें** posts every step in one
    database transaction; any step can be edited first.
  - **Questions answered from your records** (never by the AI): "aaj kitna profit hua?",
    "Sharma ka kitna udhaar hai?", "G1 mein kitna chana hai?". Profit uses each product's latest
    purchase price per kg before the sale; sales with no purchase price are reported, not guessed.
  - **Past entries**: "kal Sharma ko becha tha" is dated yesterday and shown as such.
- **स्टॉक ऑडिट**: pick a godown, count by voice (Wispr Flow) or by hand, compare with the
  records in bori, kg and quintal, investigate a difference with **जाँचें**, and (owner only)
  give reasons and approve. The approved audit is a printable reconciliation report. A count
  dictated on the voice screen can also be sent to an audit with **स्टॉक ऑडिट में जोड़ें**.
- **स्टॉक**: godown-wise stock in bori/katta and kg. **लेन-देन**: history with filters.
  **उधार**: who owes what, with each party's statement.
- **सेटअप**: parties (with the names people actually say, in Hindi or English), products with
  their bag sizes, godowns, and **Team & passwords** (owner adds staff; everyone can change their
  own password).

## Scripts (run from the repo root)

| Command                 | What it does                                                                                |
| ----------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm dev`              | Runs the API (watch mode) and the web app together                                          |
| `pnpm build`            | Builds `shared`, `api` and `web`                                                            |
| `pnpm check`            | Format check, lint, typecheck and tests (run before a PR)                                   |
| `pnpm test`             | Runs all Vitest suites (integration tests need `db:up`)                                     |
| `pnpm lint`             | ESLint with type-aware rules                                                                |
| `pnpm format`           | Formats the repo with Prettier                                                              |
| `pnpm typecheck`        | `tsc --noEmit` in every workspace                                                           |
| `pnpm db:up`            | Starts PostgreSQL and waits until it is healthy                                             |
| `pnpm db:down`          | Stops PostgreSQL (data is kept in the `pgdata` volume)                                      |
| `pnpm db:migrate`       | Creates/applies migrations and regenerates the client                                       |
| `pnpm demo:reset --yes` | Re-creates the demo data (only in a demo-only database) and verifies it                     |
| `pnpm demo:start`       | Production build, then app + API on http://localhost:4000                                   |
| `pnpm db:doctor`        | Diagnoses database/Gemini setup (`--check-ai` asks Google about the key); prints no secrets |
| `pnpm db:seed`          | Same data as `demo:reset` without migrations/verification                                   |
| `pnpm db:reset`         | Drops the local DB, re-applies migrations, re-seeds                                         |
| `pnpm db:generate`      | Regenerates the Prisma client                                                               |
| `pnpm db:studio`        | Opens Prisma Studio                                                                         |

## Data model and rules

Schema: [`apps/api/prisma/schema.prisma`](../apps/api/prisma/schema.prisma).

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
- **Stock audits never overwrite stock.** Counts are stored per audit with the recorded stock
  snapshotted at the moment of counting. Owner approval posts one `STOCK_ADJUSTMENT` voucher with
  `AUDIT_ADJUSTMENT` movements through the posting engine, records each product's balance
  before and after, and freezes the audit (database triggers reject later edits or deletion).
  Only one open audit per godown is allowed, adjustments cannot be voided, and an approval can
  never be applied twice.
- **Sign conventions.** Stock movement: + in, − out. Party balance and ledger: + the party owes
  us (udhaar), − we owe the party.

## Tests

- `apps/api/test/unit`: unit conversion, posting calculations, stock projection, name matching,
  the AI-output resolver (never inventing values), Gemini error mapping (no database).
- `apps/api/test/integration/api/voice-corpus.test.ts`: **replay corpus** of ~180 prompts
  (Hinglish, Devanagari, English; single entries, multi-step plans, questions, mistakes) that were
  run live against Gemini during QA. The recorded extractions are replayed through the real API
  and database with the same answers to the app's questions, and every ready plan is confirmed
  once (and retried with the same key). No AI calls, no quota.
- `apps/api/test/integration/api/plans.test.ts`, `voice-qa.test.ts`: multi-step plans end to end
  (purchase split across godowns, two sales, ₹62 profit), new parties, atomic rollback,
  idempotency, permissions, and the 10-scenario QA suite.
- `apps/api/test/integration/api/password-auth.test.ts`: password login, team management,
  first-owner bootstrap, and protection against cross-business account takeover.
- `apps/api/test/integration/api/voice.test.ts`: the three reference commands end to end
  (recorded Gemini output → resolver → preview → confirm → database), clarifications, safety.
- `apps/api/test/unit/audit.test.ts` and `apps/api/test/integration/api/audits.test.ts`:
  matching, shortage and excess counts; units; recounts; owner-only approval with reasons;
  repeated and concurrent approval; stock moving after a count; refusal to go negative;
  voice counts through the AI pipeline (fixture extractor, no quota); isolation; database guards.
- `apps/api/test/integration/api/demo-flow.test.ts`: the whole demo sequence in order (login,
  voice purchase, voice sale with a clarification, transfer, voice + manual audit, owner
  approval, history), retried confirmations, and the dashboard checked against independent SQL;
  plus the demo-reset safety guard.
- `apps/api/test/unit/extractor-resilience.test.ts`: Gemini timeouts, quota, overload,
  invalid answers, auth errors, fallback model, total time budget and answer cache.
- `scripts/e2e/demo-flow.cjs`: optional browser walk-through of the demo with live Gemini (see
  the Windows guide). Typing stands in for Wispr Flow.
- `apps/api/test/live`: the same commands against the **real** Gemini API. Opt-in, uses quota:
  `pnpm --filter @boltabiz/api test:live` (needs `GEMINI_API_KEY`).
- `apps/web/src/**/*.test.ts`: formatting, routing, i18n completeness, clarification answers.
- `apps/api/test/integration/api`: every HTTP endpoint through the real Express app: auth,
  business isolation, catalog CRUD, preview/confirm, idempotency, udhaar, transfers, inventory,
  dashboard.
- `apps/api/test/integration`: posting, constraints, triggers, concurrency and the seed, against
  the separate `TEST_DATABASE_URL` database, which is migrated automatically and wiped between
  tests. Never point it at your development database.

## Environment variables

All configuration lives in a single `.env` at the repo root, used by Docker Compose, the API and
the Prisma CLI. The API validates it at startup and exits with a clear message (variable names
only, never values) if anything is wrong. See [`.env.example`](.env.example) for every variable.

Secrets such as `GEMINI_API_KEY` and `JWT_SECRET` are read only by the API and are never sent to
the browser.

## API

Base path `/api/v1`. JSON in, JSON out.

- Success: `{ "data": … }` (lists add `"nextCursor"` when paginated).
- Failure: `{ "error": { "code", "message", "details?", "requestId" } }`. Codes are defined in
  `packages/shared/src/api.ts`: `VALIDATION_ERROR` 400, `UNAUTHENTICATED` 401, `FORBIDDEN` 403,
  `NOT_FOUND` 404, `CONFLICT` 409, `CONFIRMATION_REQUIRED` 428, `INSUFFICIENT_STOCK` 422,
  `RATE_LIMITED` 429.
- Money is a string with 2 decimals, quantities a string with 3 decimals (base unit unless named).
- Every response has an `x-request-id` header for tracing.
- Request schemas live in `packages/shared` so the web app validates with the same rules.

### Authentication and business context

Password login, or demo login (passwordless seeded accounts only, `DEMO_LOGIN_ENABLED`, never
in production), creates a server-side session and sets an HttpOnly, SameSite=Lax cookie
(`__Secure-` and Secure in production). Every API route except `/health` and `/auth/*` requires a
valid, unrevoked session plus a current membership. The business ID comes **only** from the
session: a `businessId` sent by the client is refused with 400. Records from another business
return 404. Write requests must be `application/json`. Details:
[security/AUTH_AND_TENANCY.md](security/AUTH_AND_TENANCY.md).

Demo users: owner `9000000001`, staff `9000000002` (after `pnpm db:seed`).

| Method | Path                  | Notes                                  |
| ------ | --------------------- | -------------------------------------- |
| GET    | `/health`             | Public                                 |
| GET    | `/auth/demo-accounts` | Public, demo only                      |
| POST   | `/auth/demo-login`    | `{ phone, businessId? }`, rate limited |
| POST   | `/auth/logout`        |                                        |
| GET    | `/auth/me`            | Current user, business and role        |

### Catalog

| Method             | Path               | Who                                                           |
| ------------------ | ------------------ | ------------------------------------------------------------- |
| GET, POST          | `/units`           | POST: owner                                                   |
| GET, POST          | `/godowns`         | POST: owner                                                   |
| GET, PATCH, DELETE | `/godowns/:id`     | owner for writes; DELETE only if never used                   |
| GET, POST          | `/items`           | `?q=` (name/alias), `?includeInactive=true`; POST: owner      |
| GET, PATCH, DELETE | `/items/:id`       | owner for writes; DELETE only if never used                   |
| POST               | `/items/:id/units` | Add a product-specific conversion `{ unitId, factor }`; owner |
| GET, POST          | `/parties`         | `?type=CUSTOMER\|SUPPLIER\|BOTH`, `?q=`                       |
| GET, PATCH, DELETE | `/parties/:id`     | DELETE: owner, only if never used                             |

### Transactions: preview, then confirm

Nothing changes stock or money without an explicit, matching confirmation:

1. `POST …/preview` with the transaction. Returns the lines with names, totals, stock before/after
   per godown, udhaar before/after, warnings (for example insufficient stock), and, when it can
   be posted, `confirm: { previewToken, transaction }`. Writes nothing.
2. `POST …` with exactly that `confirm` object and an `Idempotency-Key` header. The token is signed,
   valid for 15 minutes, and bound to this user, business and the exact input. Stock is checked
   again atomically. Returns `201`; a retry with the same key returns `200` with
   `Idempotent-Replayed: true` and the original transaction.

| Path            | Types accepted                                                  |
| --------------- | --------------------------------------------------------------- |
| `/sales`        | `SALE` (`type` optional)                                        |
| `/purchases`    | `PURCHASE` (`type` optional)                                    |
| `/payments`     | `PAYMENT_IN`, `PAYMENT_OUT`                                     |
| `/transfers`    | `STOCK_TRANSFER` (`type` optional)                              |
| `/transactions` | All, including owner-only `OPENING_STOCK` and `OPENING_BALANCE` |

Each of these also supports `GET` (history for those types). In addition:

| Method | Path                     | Notes                                                                     |
| ------ | ------------------------ | ------------------------------------------------------------------------- |
| GET    | `/transactions`          | `?type&status&partyId&itemId&godownId&from&to&limit&cursor`, newest first |
| GET    | `/transactions/:id`      | Lines, stock movements and ledger entries                                 |
| POST   | `/transactions/:id/void` | `{ reason }`, owner; appends reversals                                    |

Example (after logging in with a cookie jar):

```bash
curl -b jar -H 'content-type: application/json' -d @sale.json localhost:4000/api/v1/sales/preview
```

```bash
curl -b jar -H 'content-type: application/json' -H 'Idempotency-Key: 2f6c1d0e-sale-1' -d @confirm.json localhost:4000/api/v1/sales
```

### Voice commands

| Method | Path               | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| ------ | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/voice/interpret` | `{ text }` → `status`: `READY` (with the standard `preview` and `confirm`), `NEEDS_CLARIFICATION` (questions with options), `STOCK_COUNT` (counted vs recorded, read-only) or `UNSUPPORTED`. Answer questions by sending `{ text, extraction, answers }` back; the AI is not called again. Rate limited per user (`VOICE_REQUESTS_PER_MINUTE`). Returns `503 AI_UNAVAILABLE` if no key is configured, `429 RATE_LIMITED` if Gemini's quota is exhausted. |

Posting still happens only through `POST /transactions` with the preview's `confirm` object and
an `Idempotency-Key`.

### Stock audit and reconciliation

| Method | Path                         | Who   | Notes                                                                                                                                                           |
| ------ | ---------------------------- | ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/audits`                    | any   | `?status&godownId`                                                                                                                                              |
| POST   | `/audits`                    | any   | `{ godownId }`; 409 with `details.auditId` if one is already open for that godown                                                                               |
| GET    | `/audits/:id`                | any   | Counts vs records with every quantity in all the product's units (kg, bori, quintal), stock now, projected after approval                                       |
| GET    | `/audits/:id/report`         | any   | Reconciliation report: counted, recorded, difference, reason, balance before → after, adjustment voucher                                                        |
| PUT    | `/audits/:id/counts`         | any   | `{ lines: [{ itemId, quantity, unitId }], source?: MANUAL\|VOICE, voiceText? }`; re-counting a product replaces its count; units must be set up for the product |
| DELETE | `/audits/:id/counts/:itemId` | any   | While open                                                                                                                                                      |
| POST   | `/audits/:id/approve`        | owner | `{ reasons: [{ itemId, reason }] }`, a reason for every difference; posts the adjustment; repeated/concurrent calls → 409                                       |
| POST   | `/audits/:id/cancel`         | owner | `{ reason }`                                                                                                                                                    |

Voice counts use the same `/voice/interpret` endpoint with `context: { godownId }`, so the
audited godown is assumed when none is spoken. Missing or unconfigured units come back as
clarification questions. To investigate a difference, `/inventory/movements?itemId&godownId&from`
lists purchases, sales, transfers and earlier adjustments.

### Inventory, udhaar and dashboard

| Method | Path                   | Notes                                                                                                                                                          |
| ------ | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| GET    | `/inventory/stock`     | Per product and godown, in base units and every configured unit                                                                                                |
| GET    | `/inventory/movements` | Stock card, `?itemId&godownId&from&to&limit&cursor`                                                                                                            |
| GET    | `/parties/:id/ledger`  | Statement with running balance, paginated                                                                                                                      |
| GET    | `/ledger/outstanding`  | `?direction=RECEIVABLE\|PAYABLE`, largest first, with totals                                                                                                   |
| GET    | `/dashboard/summary`   | `?date=YYYY-MM-DD` (India time): sales, purchases, payments, money in/out by mode, outstanding, stock by godown, recent transactions. Voided entries excluded. |

## Troubleshooting

- **Anything database- or AI-related:** run `pnpm db:doctor` (add `--check-ai` to validate the
  Gemini key). It names the exact cause and fix, and never prints secrets. Windows specifics are in
  [docs/WINDOWS_SETUP.md](WINDOWS_SETUP.md#troubleshooting).

- **Port 5432 already in use:** set `POSTGRES_PORT=5433` in `.env` and change the port in
  `DATABASE_URL` to match.
- **Init SQL did not run:** scripts in `docker/postgres/init` only run on an empty volume. Reset
  local data with `docker compose down -v` (this deletes your local database) and run
  `pnpm db:up` again.
- **API exits with "Invalid environment configuration":** compare your `.env` with `.env.example`.
