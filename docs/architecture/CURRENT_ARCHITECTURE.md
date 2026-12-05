# BoltaBiz — Current architecture (as of commit 3eb2530)

> **Reading guide (Phase 0, commit `3eb2530`, 5 Dec 2026).** **Verified** = checked in the code, tests or live site at that commit, with file evidence. **Limitation** = a verified gap. **Recommendation** = proposed action, not yet done. **Hypothesis** = an unvalidated assumption to test with real customers. No customer interviews, market validation or traction exist yet.

## System architecture

```mermaid
flowchart LR
  subgraph Device["Owner / staff device"]
    WF["Wispr Flow (OS dictation)"] -->|types text| WEB["React web app (Vite build)"]
  end
  WEB -->|HTTPS JSON, session cookie| API
  subgraph Server["One Node.js process (Express)"]
    API["/api/v1 routers"] --> MOD["Modules: auth, team, catalog, posting, transactions, plans,
      ledger, inventory, audits, dashboard, udhaar, reminders, whatsapp, voice, assistant"]
    SCHED["Reminder scheduler (setInterval, 15 min)"] --> MOD
    STATIC["Static web app (--serve-web)"]
  end
  MOD -->|Prisma 7 + pg| DB[("PostgreSQL 16")]
  MOD -->|text only, server-side key| GEM["Google Gemini API"]
  WEB -.->|owner opens wa.me link| WA["WhatsApp (owner sends)"]
```

## Module dependency overview

```
packages/shared  (zod schemas, contracts, language, WhatsApp text builder)
      ▲                         ▲
      │                         │
apps/web (React)          apps/api (Express)
                           ├── middleware: auth (session → actor), errorHandler, rateLimit
                           ├── lib: prisma, tokens (HMAC), password (scrypt), logger (pino), errors
                           ├── domain: decimal, units, posting plan (pure), businessDate
                           ├── modules/posting  ◀── transactions, plans, audits, assistant(confirm)
                           ├── modules/udhaar   ◀── reminders, whatsapp, transactions(preview)
                           ├── modules/voice    ──▶ Gemini extractor ──▶ resolver ──▶ plans/preview
                           └── modules/assistant ─▶ Gemini chat (tools: read-only + prepare) ─▶ plans
```

Rule observed in the code: only `modules/posting` (`writePosting`) writes financial rows. Everything else either reads, prepares a preview, or calls posting.

## API architecture

- REST/JSON under `/api/v1`, envelope `{ data }` / `{ error: { code, message, details } }`, zod validation on every input (`lib/validation.ts`).
- Public: `/health`, `/auth/*` (config, demo-accounts and demo-login only when enabled, login, logout).
- Protected prefixes (`app.ts` `PROTECTED_PREFIXES`): `requireAuth` verifies the HMAC session cookie and re-reads the membership on each request; owner-only routes use `requireRole('OWNER')` or service checks.
- Writes require `Content-Type: application/json` (with SameSite=Lax cookies this blocks cross-site form posts).
- Two-step writes: `POST …/preview` → signed token → `POST …` with token + `Idempotency-Key`.
- Cursor pagination on ledgers and transaction history; Udhaar lists use page/limit.

## Data flow — purchase / sale posting

```mermaid
sequenceDiagram
  participant U as User (web)
  participant API as API
  participant DB as PostgreSQL
  U->>API: POST /sales/preview {party, lines, payment}
  API->>DB: read catalog, stock, party (business-scoped)
  API-->>U: preview (lines, totals, stock before→after, udhaar, due date) + signed token
  U->>API: POST /sales {token, same input} + Idempotency-Key
  API->>DB: BEGIN
  API->>DB: UPDATE businesses SET voucherCounter+1 (row lock: serialises the business)
  API->>DB: INSERT transaction, lines, stock_movements
  API->>DB: UPDATE stock_balances … WHERE quantity >= delta (else INSUFFICIENT_STOCK → rollback)
  API->>DB: UPDATE parties.balance; INSERT ledger_entries; INSERT payment_allocations (FOR UPDATE)
  API->>DB: COMMIT (unique idempotency key → replay returns the original)
  API-->>U: posted transaction
```

## Data flow — voice-based transaction

```mermaid
sequenceDiagram
  participant O as Owner
  participant WF as Wispr Flow
  participant W as Web app
  participant API as API
  participant G as Gemini
  O->>WF: speaks Hinglish
  WF->>W: types text into textarea
  W->>API: POST /voice/interpret {text} (rate-limited per user)
  API->>G: text + product/unit/godown names (no party names)
  G-->>API: JSON mentions (zod-validated; retry/fallback model)
  API->>API: resolver: match to this business, convert units, compute amounts
  alt missing / ambiguous
    API-->>W: one question (chips / select)
    W->>API: answer → re-resolve
  end
  API-->>W: preview + signed token (nothing written)
  O->>W: presses Confirm
  W->>API: confirm (token + Idempotency-Key) → posting flow above
```

## Authentication flow

1. `POST /auth/login {phone, password}` (rate-limited per IP, in memory) → scrypt verify (constant work for unknown phones) → membership(s).
2. Session = HMAC-SHA256 signed token `{sub: userId, bid: businessId, exp}` in an `httpOnly`, `SameSite=Lax`, `Secure` (production) cookie, 12 h default.
3. Every protected request: verify signature + expiry → load membership (user, business) → actor `{userId, businessId, role}`. Removing a membership ends access immediately.
4. Logout clears the cookie only; a copied token stays valid until it expires (no server-side revocation). Password change does not end other sessions.
5. Demo mode (`DEMO_LOGIN_ENABLED`): phone-only login for seeded users.

## Background reminder processing

```
server.ts → startReminderScheduler (every 15 min, first tick after 5 s)
  for each business with remindersEnabled:
    runDaily(): upsert reminder_runs(business, local date) → skip if SUCCEEDED, give up after 5 attempts
      runReminders(): one DB transaction, pg_advisory_xact_lock(business)
        cancel reminders of paid/voided bills; reopen ended snoozes
        create latest due occurrence per open bill (unique dedupeKey; skipDuplicates)
        raise PROMISE_MISSED once; supersede older occurrences
Dashboard GET /udhaar/reminders also calls runReminders (idempotent) before reading.
```

## Deployment architecture

|             | Local / evaluator                                                                                        | Render (current live demo)                                          |
| ----------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Start       | `docker compose up --build`                                                                              | Blueprint `render.yaml`, Docker runtime                             |
| App         | 1 container, port 3000 (loopback)                                                                        | 1 free web service, `PORT` from Render, HTTPS via Render/Cloudflare |
| Database    | `postgres:16-alpine`, named volume                                                                       | Render managed Postgres, **free plan**                              |
| Start-up    | `docker/entrypoint.sh`: ephemeral JWT secret if unset → `prisma migrate deploy` → seed if empty → server | same entrypoint; `JWT_SECRET` generated by Render (stable)          |
| Secrets     | optional `.env` (`GEMINI_API_KEY`)                                                                       | Render dashboard env vars                                           |
| Health      | Docker `HEALTHCHECK` → `/api/v1/health` (checks DB)                                                      | Render health check same path                                       |
| Demo access | phone-only demo login on localhost                                                                       | **phone-only demo login public**                                    |

## Weaknesses and risks

1. In-memory conversation store, rate limiters, AI cache — lost on restart; not shared across instances.
2. Scheduler inside the web process; free instance sleeps → reminders run only while awake.
3. No CI, monitoring, alerting or error tracking; logs only in Render's console.
4. Migrations run on start without a prior backup; no restore drill.
5. Business isolation relies on application code (no RLS); covered by tests but not systematically per route.
6. Postings serialised per business (correct; limits throughput — acceptable).

## Recommendation

**Retain the modular monolith.** It keeps stock + ledger updates in one ACID transaction, is cheap to run, and suits two engineers. Improve inside it: persist assistant conversations in PostgreSQL, move rate limits to PostgreSQL when a second instance is needed, add CI and monitoring, and run the scheduler as a separate process (same codebase) only when instances must sleep or scale.
