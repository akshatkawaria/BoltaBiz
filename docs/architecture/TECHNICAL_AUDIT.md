# BoltaBiz — Technical audit (Phase 0)

> **Reading guide (Phase 0, commit `3eb2530`, 5 Dec 2026).** **Verified** = checked in the code, tests or live site at that commit, with file evidence. **Limitation** = a verified gap. **Recommendation** = proposed action, not yet done. **Hypothesis** = an unvalidated assumption to test with real customers. No customer interviews, market validation or traction exist yet.

**Scope:** repository `akshatkawaria/BoltaBiz`, branch `main`, commit
`3eb2530d2c497bb554d43f036c0c56c5c0df4753` (same on GitHub; default branch `main`; public).
Audited 5 Dec 2026, read-only. Live site `https://boltabiz.onrender.com` checked with read-only
requests only (health, login configuration, home page, response headers).

**Evidence base:** source code, migrations and tests in the repository, plus test runs on this
commit's code during the 30 Nov release:

| Package | Tests passed |
| ------- | ------------ |
| API     | 743          |
| Shared  | 93           |
| Web     | 47           |

There is no CI, so tests only run when someone runs them by hand. **No real customer has used the
product.** Voice accuracy has been checked only with prompts written by the team.

Classification key:

| Status          | Meaning                      |
| --------------- | ---------------------------- |
| COMPLETE        | Works end to end, with tests |
| PARTIAL         | Works with significant gaps  |
| EXPERIMENTAL    | Present but off or unproven  |
| BROKEN          | Fails                        |
| NOT IMPLEMENTED | Absent                       |

## 1. Feature status (Task 1)

| Feature                           | Status                              | Actual behaviour                                                                                                                                                                                                                                                                    | Evidence (code)                                                                                                                                 | Evidence (tests)                                                                                                                                                                                     |
| --------------------------------- | ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wispr Flow integration            | COMPLETE (by design: text boundary) | Wispr Flow is an OS dictation app that types into an ordinary `<textarea>`. There is no SDK, webhook or API. BoltaBiz never accesses the microphone. Typing is equivalent. The assistant can auto-send 1.5 s after the text stops changing.                                         | `apps/web/src/features/voice/VoicePage.tsx`, `apps/web/src/features/assistant/AssistantPage.tsx`, `apps/web/src/features/assistant/autoSend.ts` | `apps/web/src/features/assistant/autoSend.test.ts`                                                                                                                                                   |
| Speak & Entry (voice entry)       | COMPLETE                            | Text → Gemini extraction → deterministic resolver → one question at a time → preview → confirm. Multi-step plans, e.g. a purchase and a payment in one sentence. Input up to 2,000 characters.                                                                                      | `apps/api/src/modules/voice/*`, `apps/api/src/modules/plans/*`, `packages/shared/src/voice.ts`                                                  | `voice.test.ts`, `plans.test.ts`, `questions.test.ts`, `voice-corpus.test.ts` (recorded corpus), `voice-qa.test.ts` (recorded AI answers), `unit/plan-resolve.test.ts`, `unit/voice-resolve.test.ts` |
| Conversational assistant          | PARTIAL                             | Gemini function-calling chat. Tools read stock, balances, summaries and recent transactions, or prepare a plan. Writing requires the user's Confirm. Conversation state is **in memory** (30-minute lifetime) and is lost on restart or deploy. There is no usage or cost tracking. | `apps/api/src/modules/assistant/{chat.service,conversations,tools,chatModel}.ts`                                                                | `assistant-chat.test.ts`, `assistant.test.ts`                                                                                                                                                        |
| Gemini Live (spoken two-way)      | EXPERIMENTAL                        | Off by default (`GEMINI_LIVE_ENABLED=false`). It would mint short-lived tokens.                                                                                                                                                                                                     | `apps/api/src/modules/assistant/live.ts`                                                                                                        | `assistant.test.ts` (token route)                                                                                                                                                                    |
| Hindi / Hinglish / English        | COMPLETE                            | Hindi and English UI with an identical set of message keys. Replies follow the spoken language, not the script. Hinglish understanding relies on Gemini, with deterministic name matching including Devanagari party names.                                                         | `packages/shared/src/language.ts`, `apps/web/src/lib/i18n/messages.ts`, `apps/api/src/modules/voice/`                                           | `language.test.ts`, `messages.test.ts`, `unit/party-matching.test.ts`                                                                                                                                |
| Purchases and sales               | COMPLETE                            | Lines, units, rates, payments at the counter, voids by reversal. The voucher counter is per business.                                                                                                                                                                               | `apps/api/src/modules/posting/posting.service.ts`, `apps/api/src/domain/posting.ts`                                                             | `posting.test.ts`, `transactions.test.ts`, `unit/posting.test.ts`, `demo-flow.test.ts`                                                                                                               |
| GST invoices / bill printing      | NOT IMPLEMENTED                     | No GSTIN, HSN or tax fields and no invoice PDF. Only the audit report is printable.                                                                                                                                                                                                 | `apps/api/prisma/schema.prisma` has no tax fields                                                                                               | —                                                                                                                                                                                                    |
| Preview and explicit confirmation | COMPLETE                            | Preview returns a signed token bound to a fingerprint of the exact input. Confirm requires the token and an `Idempotency-Key`. The assistant confirms only its own server-held preview.                                                                                             | `apps/api/src/modules/transactions/transactions.workflow.ts`, `apps/api/src/lib/tokens.ts`, `apps/api/src/modules/plans/plans.service.ts`       | `transactions.test.ts`, `plans.test.ts`, `unit/security.test.ts`                                                                                                                                     |
| Inventory and godowns             | COMPLETE                            | Stock per godown, transfers, negative stock blocked (owner override with a reason), stock audits (staff count, owner approves, correction voucher).                                                                                                                                 | `apps/api/src/modules/inventory/*`, `apps/api/src/modules/audits/*`                                                                             | `inventory-dashboard.test.ts`, `audits.test.ts`, `unit/audit.test.ts`                                                                                                                                |
| Packaging configurations          | COMPLETE                            | Multiple package sizes per product (e.g. 30/40/50 kg bori). Quantities are shown as whole bags plus remainder.                                                                                                                                                                      | `apps/api/src/modules/catalog/catalog.service.ts`, `apps/api/src/domain/units.ts`                                                               | `packaging.test.ts`, `whole-bags.test.ts`, `unit/whole-packages.test.ts`, `unit/units.test.ts`                                                                                                       |
| Customers and suppliers           | PARTIAL                             | Name, type (customer/supplier/both), phone, aliases, credit term, WhatsApp opt-out and consent. No address, GSTIN or credit limit.                                                                                                                                                  | `apps/api/src/modules/catalog/*`                                                                                                                | `catalog.test.ts`                                                                                                                                                                                    |
| Udhaar accounting                 | COMPLETE                            | Signed party balance cached from an append-only ledger. Bill-wise view reconciles with the ledger (`/udhaar/reconcile`).                                                                                                                                                            | `apps/api/src/modules/ledger/*`, `apps/api/src/modules/udhaar/*`, `docs/UDHAAR.md`                                                              | `udhaar-accounting.test.ts`, `udhaar.test.ts`, `udhaar-e2e.test.ts`                                                                                                                                  |
| Bill-wise payment allocation      | PARTIAL                             | Validated in preview and again under row locks; voids reopen bills. **Payments entered by voice or the assistant are not allocated** and stay "on account". Historical payments stay on account until the owner applies them.                                                       | `apps/api/src/modules/udhaar/openItems.ts`                                                                                                      | `udhaar-accounting.test.ts` (incl. a concurrency test)                                                                                                                                               |
| Due dates and ageing              | COMPLETE                            | Priority: date on the bill > bill term > party term > business default. Ageing in the business time zone. Changes are audited; due dates are never invented.                                                                                                                        | `apps/api/src/domain/businessDate.ts`, `apps/api/src/modules/udhaar/udhaar.service.ts`                                                          | `unit/business-date.test.ts`, `udhaar-views.test.ts`                                                                                                                                                 |
| Reminders and follow-ups          | COMPLETE (in-app only)              | Database-backed and idempotent (unique key per occurrence plus an advisory lock). Runs once per business per day, with retries. Respects promises and snoozes. No push, SMS or email notifications.                                                                                 | `apps/api/src/modules/reminders/*`                                                                                                              | `reminders.test.ts`, `unit/reminder-schedule.test.ts`, `api/reminders.test.ts`                                                                                                                       |
| WhatsApp message preparation      | COMPLETE (manual send)              | Hindi/English draft and official `wa.me` link. Records only "prepared" or "opened". Opt-out and consent are stored. Automated sending: EXPERIMENTAL foundation, disabled and unwired.                                                                                               | `apps/api/src/modules/whatsapp/*`, `packages/shared/src/whatsapp.ts`, `docs/WHATSAPP.md`                                                        | `whatsapp.test.ts`, `shared/whatsapp.test.ts`, `unit/whatsapp-cloud-api.test.ts`                                                                                                                     |
| Authentication and team           | PARTIAL                             | Phone + password (scrypt), owner manages staff, business picker. Phone-only demo login when enabled. **No OTP, no self-service password reset, no session revocation** (logout only clears the cookie).                                                                             | `apps/api/src/modules/auth/*`, `apps/api/src/modules/team/*`, `apps/api/src/lib/password.ts`                                                    | `auth.test.ts`, `password-auth.test.ts`                                                                                                                                                              |
| Docker demo                       | COMPLETE                            | `docker compose up --build` gives PostgreSQL, migrations, seed (empty database only) and the app on :3000, with no secrets needed. Verified from a fresh public clone on 30 Nov.                                                                                                    | `docker-compose.yml`, `Dockerfile`, `docker/entrypoint.sh`, `apps/api/prisma/seed-if-empty.ts`                                                  | Manual fresh-clone run (see release report)                                                                                                                                                          |
| Render deployment                 | PARTIAL (demo-grade)                | Free web service plus free Postgres. **Public phone-only demo login is ON and a Gemini key is configured.** Cold start about 65 s.                                                                                                                                                  | `render.yaml`; live `/api/v1/auth/config` → `demoLogin: true`                                                                                   | Live read-only check, 5 Dec                                                                                                                                                                          |
| Offline / low bandwidth           | NOT IMPLEMENTED                     | No service worker or offline queue. gzip is on. Interrupted confirms are safe to retry (idempotency key).                                                                                                                                                                           | `apps/api/src/app.ts` (compression)                                                                                                             | —                                                                                                                                                                                                    |
| CI                                | NOT IMPLEMENTED                     | No `.github/workflows`.                                                                                                                                                                                                                                                             | —                                                                                                                                               | —                                                                                                                                                                                                    |
| Backups and restore               | NOT IMPLEMENTED (operationally)     | Only described in `docs/DEPLOYMENT.md`; no tested restore.                                                                                                                                                                                                                          | —                                                                                                                                               | —                                                                                                                                                                                                    |

## 2. Database and financial reliability (Task 4)

| Area                       | Finding                                                                                                                                                                                                                                                                                          | Assessment                                                                        |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------- |
| Business ownership         | Every business table has `businessId`. 7 models have `@@unique([businessId, id])`, and 30 composite foreign keys `(businessId, x) → (businessId, id)` stop cross-business references at the database level.                                                                                      | Strong                                                                            |
| Isolation in queries       | Enforced in application code: every service filters by the session's `businessId`. **No PostgreSQL row-level security.** The actor comes only from the signed session, re-checked against `memberships` on every request.                                                                        | Adequate; needs a systematic test                                                 |
| Decimal precision          | Money `Decimal(14,2)`, quantities `Decimal(14,3)`, unit factors `Decimal(14,6)`. Arithmetic uses a 40-digit Decimal with half-up rounding at defined points. No floats in the API.                                                                                                               | Strong                                                                            |
| Inventory movements        | Append-only `stock_movements`, cached `stock_balances`. Decrements are a conditional update (`quantity >= delta`), so stock cannot go negative under concurrency without an override.                                                                                                            | Strong                                                                            |
| Ledger                     | Append-only `ledger_entries` with `balanceAfter`. Cached `parties.balance` is updated in the same transaction. A consistency checker exists (`modules/posting/consistency.ts`).                                                                                                                  | Strong                                                                            |
| Atomicity                  | One `db.$transaction` per posting covers voucher number, transaction, lines, movements, stock, ledger, party balance and allocations. Plans post all steps in one transaction.                                                                                                                   | Strong                                                                            |
| Concurrency                | Each posting first increments `businesses.voucherCounter`, a row lock that **serialises all postings of a business**. Allocations take `SELECT … FOR UPDATE` on payment and bills.                                                                                                               | Correct; it caps write throughput per business, which is acceptable at this scale |
| Idempotency and duplicates | `@@unique([businessId, idempotencyKey])`. A replay returns the original. Concurrent duplicates are caught by the unique violation. The web reuses one key per preview.                                                                                                                           | Strong                                                                            |
| Corrections and voids      | Void (owner only, with reason) appends REVERSAL entries. DB trigger `boltabiz_guard_transaction_update` rejects edits to posted financial fields and any change to VOID rows. `transactions_no_delete` blocks deletes.                                                                           | Strong                                                                            |
| Audit-history integrity    | Append-only triggers on ledger entries, stock movements, transaction lines, payment allocations, due-date changes and follow-ups. Stock audit guards exist. **No general audit log** of non-financial owner actions (settings, terms, team changes, opt-outs), and no record of who viewed data. | Partial                                                                           |
| Migrations                 | 7 forward-only Prisma migrations, applied at container start (`prisma migrate deploy`). Additive since the Udhaar work. No automatic backup before migrating, and no tested rollback or restore.                                                                                                 | Weak operationally                                                                |
| Restoration                | No backup schedule or restore drill on the live (free) database.                                                                                                                                                                                                                                 | Missing                                                                           |

**Tests needed to prove business isolation** (some exist; make them systematic):

1. A generated route matrix. For every authenticated route, create businesses A and B, act as A
   against B's ids, and expect 404/403 with no data in the response. Fail the build if a new route
   is not in the matrix.
2. Write paths: as A, post a payment, allocation, transfer, void, due-date change, follow-up or
   opt-out using B's ids. Assert B's rows, stock, ledger and balances are unchanged.
3. Session tampering: a forged or expired cookie, and a cookie of a user removed from A, must fail.
   (Partly covered in `unit/security.test.ts` and `auth.test.ts`.)
4. A database-level test: inserting a row that references another business's id must fail on the
   composite foreign keys (`constraints.test.ts` covers some).
5. AI paths: a voice or assistant request naming B's party or product must never resolve to B's
   records.
6. Optional later: add PostgreSQL RLS as defence in depth, and run the matrix with RLS on.

## 3. Voice and AI (Task 5)

| Topic                        | Actual behaviour                                                                                                                                                                                      | Evidence                                               |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Speech-input boundary        | Speech is never processed by BoltaBiz. Wispr Flow (on the user's device) produces text, and BoltaBiz receives text only. Limit 2,000 characters.                                                      | `packages/shared/src/voice.ts:191`                     |
| Language detection           | Deterministic detector (script plus Hinglish word cues). The conversation keeps its language; replies are localised.                                                                                  | `packages/shared/src/language.ts`                      |
| Hinglish handling            | Gemini extraction plus deterministic matching. Devanagari party names match English records. Inflected Hindi item names are handled for stock questions.                                              | `unit/party-matching.test.ts`, `voice-corpus.json`     |
| Gemini integration           | `@google/genai`, server-side only. Primary model plus fallback models. Per-attempt and total timeouts. Invalid output retried once. A 10-minute in-memory cache stops identical text being re-billed. | `modules/voice/extractor.ts`                           |
| Structured output validation | Gemini output is parsed with Zod (`aiPlanSchema` / `aiExtractionSchema`); anything else is rejected. Gemini returns mentions only, never amounts.                                                     | `extractor.ts:129-130`                                 |
| Product and party matching   | Deterministic resolver against this business's catalogue only. Ambiguity → question, never a guess.                                                                                                   | `modules/voice/resolve*`, `unit/voice-resolve.test.ts` |
| Clarification state          | Voice page: client holds the draft; questions are answered and resubmitted. Assistant: server-side in-memory conversation (lost on restart).                                                          | `modules/assistant/conversations.ts`                   |
| Preview → confirm → post     | The same preview and confirm endpoints as manual entry. Confirm needs a signed token matching the exact input.                                                                                        | `transactions.workflow.ts`, `plans.service.ts`         |
| Failure recovery             | Timeout, quota or overload → fallback model → user message. Manual entry ("AI के बिना एंट्री करें", entry without AI) always available. No key → clear "AI key not set".                                   | `voice.service.ts`, `chat.service.ts`                  |
| Rate limiting                | Per user: voice 20/min (configurable), assistant chat limit, live sessions 6/min. **In memory**, single instance.                                                                                     | `voice.routes.ts:12`, `assistant.routes.ts:61,123,150` |
| AI cost tracking             | **NOT IMPLEMENTED.** Token usage from Gemini responses is never read or stored, and there is no per-business budget.                                                                                  | `grep usageMetadata` → 0 hits                          |
| No-key fallback              | Starts without a key. AI routes return `AI_UNAVAILABLE` with reason `AI_NOT_CONFIGURED`.                                                                                                              | `voice.test.ts`, `assistant-chat.test.ts`              |

**Can AI output cause an unvalidated database mutation? No, on this commit.** All writes go
through `postTransaction` or `confirmPlan`. Both re-validate the input with Zod and recompute
everything with deterministic code. They require a server-signed preview token bound to the exact
input, plus an idempotency key, and the token is only obtained by the user's Confirm action. The
assistant's tools are read-only or "prepare" a plan. The only write is `/assistant/confirm`,
triggered by the user's button.

**Proposed provider-independent voice-input interface (not implemented):**

```ts
/** Anything that turns a person's speech into text BoltaBiz can interpret. */
interface VoiceInputSource {
  id: 'wispr-flow' | 'os-dictation' | 'browser-speech' | 'server-stt';
  /** Where speech becomes text: on the device (no audio reaches us) or on our server. */
  boundary: 'device' | 'server';
  /** Text plus optional metadata, never raw audio unless boundary = 'server'. */
  onText(
    cb: (t: { text: string; language?: string; confidence?: number; isFinal: boolean }) => void,
  ): void;
}
```

The API contract already accepts text only (`/voice/interpret`, `/assistant/chat`), so new sources
can be added in the web app without backend change. Server-side speech-to-text would be a separate
module behind the same text contract, with its own consent and retention rules.

**Evaluating voice accuracy with real owners and Indian accents:**

1. Collect consented transcripts (text only) of real dictations during pilot observation.
2. Label the intended transaction by hand.
3. Measure per field (party, item, quantity, unit, rate, payment, godown): exact-match rate,
   questions asked per entry, wrong-field rate after confirm (corrections/voids), and time to
   confirm.
4. Separate the two error sources: speech-to-text errors (Wispr Flow output vs what was said,
   checked against a recording only if the owner consents) and interpretation errors (correct text,
   wrong fields).
5. Report by speaker, noise level and code-mixing.
6. Add failing cases to `voice-corpus.json` as regression tests.

## 4. Architecture weaknesses and risks (summary; details in CURRENT_ARCHITECTURE.md)

1. In-memory state: conversations, rate limiters and the AI cache. Fine on one instance, but lost
   on deploy or restart, and not shared if scaled out.
2. The background scheduler runs inside the web process. Free Render instances sleep when idle, so
   reminders only run while awake. The dashboard refreshes them on view, so they are never stale
   when seen.
3. No CI, error monitoring or alerting.
4. Migrations run at start with no backup step.
5. Postings are serialised per business. Correct, and fine for small businesses.

**Recommendation: keep the modular monolith.** One deployable Node process with clear modules
(`auth`, `catalog`, `posting`, `udhaar`, `reminders`, `voice`, `assistant`, …) and one PostgreSQL
database fits a 2-person team and the transactional needs: stock and ledger must change in one
database transaction. Microservices would break that atomicity and add operational load with no
current benefit. Revisit only if a concrete need appears, such as a heavy speech-to-text worker
or a separately scaled reminder sender.

## 5. Mobile, UX and connectivity (Task 6)

| Area                           | Finding                                                                                                                                                                                           | Evidence                                                                     |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Android-sized screens (390 px) | All pages render without horizontal overflow, in Hindi and English. Bottom tab bar on phones. Card layouts replace tables on Udhaar.                                                              | Browser sweep, 29 Nov (16 page and language combinations, no console errors) |
| Small displays                 | Tables scroll inside their cards. Long Hindi labels wrap. Dense pages (Setup, party detail) need a lot of scrolling.                                                                              | Screenshots from QA runs                                                     |
| Hindi / English                | Complete key parity between the two languages (test enforced). Hindi is the default. Toggle in the header.                                                                                        | `apps/web/src/lib/i18n/messages.test.ts`                                     |
| Low bandwidth                  | gzip on. A single bundle of a few hundred kB loaded once. No offline mode.                                                                                                                        | `app.ts` compression                                                         |
| Interrupted requests           | Confirm is safe to retry: the same idempotency key per preview, so no duplicate posting. A preview token expires, so the user must preview again. Assistant state is lost if the server restarts. | `PreviewPanel.tsx`, `transactions.workflow.ts`                               |
| Long dictation                 | Up to 2,000 characters. Multi-step plans split a long instruction into several entries, shown together for one confirmation.                                                                      | `packages/shared/src/voice.ts`                                               |
| Users new to business software | One question at a time, plain-language previews and whole-bag display help. Setup (parties, items, bag sizes, godowns) is the hardest part and needs assistance.                                  | `features/setup/*`                                                           |

**Biggest onboarding obstacles:**

1. Initial data setup (masters and opening balances).
2. Installing and learning Wispr Flow on the owner's device. On Android, phone voice typing is the likely substitute.
3. Trusting the numbers: weekly reconciliation with the register is needed.
4. Weak connectivity at godowns.
5. Login: no OTP or recovery today.

## 6. Deployment and operations (Task 8)

| Item                          | Current (hackathon/demo)                                                                         | Needed for production                                                                                                           |
| ----------------------------- | ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| Application service           | Render **free** web service (Docker). Sleeps when idle; the 5 Dec check took about 65 s to wake. | Paid always-on instance. Separate production and demo services.                                                                 |
| Database plan                 | Render **free** Postgres (time-limited; check Render's current terms)                            | Paid Postgres with automated daily backups and point-in-time recovery if available                                              |
| Persistence                   | Free DB only; no copies                                                                          | Backups plus an off-platform export (e.g. a nightly `pg_dump` to separate storage)                                              |
| Backups / restore             | None / not tested                                                                                | Documented restore, drilled quarterly and before risky migrations                                                               |
| Environment                   | `render.yaml`: generated `JWT_SECRET`, Gemini key in the dashboard, demo login **on**, seed on   | Production: demo login off, no seed, paid Gemini key, `COOKIE_SECURE` on (default in production)                                |
| Health checks                 | `/api/v1/health` checks the database (Render health check)                                       | Same, plus an external uptime monitor; hide the AI details                                                                      |
| Logs                          | pino JSON in the Render console; cookies redacted                                                | Retention, search and alerts on error rates                                                                                     |
| Monitoring / error visibility | None                                                                                             | Error tracking plus uptime alert to the team's phones                                                                           |
| Deployment rollback           | Render redeploys previous builds, but migrations are forward-only                                | Back up before migrating. Keep migrations additive (as today). Rehearse rollback.                                               |
| Cost and scaling risks        | Free tier: sleep, limits, expiry. Gemini usage untracked. Public demo can consume the key.       | Budget for paid web + DB + Gemini. Per-business AI caps. One instance is enough for the pilot; in-memory state blocks a second. |

**Hackathon/demo setup vs production-ready:** the current Render deployment is a public demo.
It must not hold real customer data.
