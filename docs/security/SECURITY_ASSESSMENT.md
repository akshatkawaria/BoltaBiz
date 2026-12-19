# BoltaBiz — Security and privacy assessment (Phase 0)

> **Reading guide (Phase 0, commit `3eb2530`, 5 Dec 2026).** **Verified** = checked in the code, tests or live site at that commit, with file evidence. **Limitation** = a verified gap. **Recommendation** = proposed action, not yet done. **Hypothesis** = an unvalidated assumption to test with real customers. No customer interviews, market validation or traction exist yet.

Commit `3eb2530`, 5 Dec 2026. This is a read-only review of code, configuration and the live site's
response headers. Reference: **OWASP ASVS 5.0.0**, grouped by its chapters (chapter names as
published in 5.0.0). It is an engineering assessment, not a certification. No penetration test
was performed.

## Phase 1A update (branch `phase-1/security-hardening`)

The Phase 0 findings below are kept as written. Phase 1A addressed these in code; details are in
[AUTH_AND_TENANCY.md](AUTH_AND_TENANCY.md):

- **V7 session revocation:** fixed. Server-side `sessions` rows; logout, password change and owner
  reset revoke them.
- **V6 per-account lockout:** fixed. 5 failures lock the account for 15 minutes.
- **V6 demo login:** fixed.
  - Refused in production (the server won't start).
  - Limited to passwordless demo accounts everywhere.
  - The demo account list no longer exposes real users.
- **V8 isolation proof:** done. A route-matrix test covers every route; authentication is deny by
  default; client-supplied business ids are refused.
- **V13 health disclosure:** fixed. Production `/health` shows only up or down.
- **V13 configuration:** `APP_ENV` separates demo and production and fails closed on unsafe
  settings.

Still open:

- OTP and recovery;
- moving in-memory rate limits to the database;
- row-level security;
- a general audit log;
- backups, monitoring, CI, and a paid AI tier (operational).

## Summary

The core is sound for a small product:

- the session decides the business context;
- membership is re-checked on every request;
- financial writes need a signed preview, a server-side recomputation and an idempotency key;
- history tables are append-only by trigger;
- secrets stay server-side.

The main risks are **operational and around identity**:

- the live site has a public, password-free demo login with a real Gemini key;
- there are no backups and no tested restore;
- sessions can't be revoked;
- there's no OTP or recovery flow;
- there's no monitoring.

None of these blocks the 1–5 business pilot once the P0 items are done.

## Findings by ASVS 5.0.0 chapter

| ASVS chapter                            | Current state                                                                                                                                                                                                        | Evidence                                                       | Gap                                                                                                                                                      |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 Encoding and Sanitization            | React escapes output; no `dangerouslySetInnerHTML` found in app features; Prisma tagged templates for raw SQL; the only `$executeRawUnsafe` is the dev/test reset with a fixed table list and a production guard     | `apps/api/src/lib/dbReset.ts`                                  | Low                                                                                                                                                      |
| V2 Validation and Business Logic        | Zod on every input; amounts ≤ 2 decimals; dates are real calendar dates; allocation limits; business rules enforced server-side (negative stock, over-allocation, void rules) plus DB triggers and CHECK constraints | `packages/shared/src/*`, migrations                            | Low                                                                                                                                                      |
| V3 Web Frontend Security                | Helmet: CSP `default-src 'self'`, HSTS (live), `nosniff`, `X-Frame-Options: SAMEORIGIN`; `x-powered-by` off                                                                                                          | `apps/api/src/app.ts:109-130`; live headers                    | CSP allows Gemini endpoints for the (disabled) Live mode — tighten when unused                                                                           |
| V4 API and Web Service                  | JSON-only writes (blocks cross-site form posts with SameSite=Lax), consistent error envelope, request IDs; body limit 100 kb                                                                                         | `app.ts` `requireJsonBody`, `express.json({limit})`            | No API versioning policy beyond `/v1` (acceptable)                                                                                                       |
| V5 File Handling                        | No file uploads                                                                                                                                                                                                      | —                                                              | N/A                                                                                                                                                      |
| V6 Authentication                       | Phone + password, scrypt (N=16384, r=8, p=1, 16-byte salt), constant-work on unknown users; login rate limit **per IP, in memory**; demo phone-only login when enabled                                               | `lib/password.ts`, `modules/auth/*`, `middleware/rateLimit.ts` | **No per-account lockout, no OTP/2-step, no password reset/recovery flow, no password strength policy check beyond schema**; demo login public on Render |
| V7 Session Management                   | HMAC-SHA256 token in `httpOnly`, `SameSite=Lax`, `Secure` cookie, 12 h                                                                                                                                               | `lib/tokens.ts`, `auth.routes.ts:24-48`                        | **No server-side revocation**: logout clears the cookie only; password change and "log out everywhere" do not invalidate tokens                          |
| V8 Authorization                        | Actor from session only; membership re-read per request; owner-only checks (35 sites) for voids, settings, terms, allocations, team, overrides; business-scoped queries + 30 composite FKs                           | `middleware/auth.ts`, services                                 | No row-level security; isolation proven by tests on many but not all routes (systematic route matrix needed)                                             |
| V9 Self-contained Tokens                | Custom compact HMAC tokens with `typ` and `exp`, timing-safe compare; preview tokens bound to input fingerprint                                                                                                      | `lib/tokens.ts`                                                | Single shared secret, no key rotation (`kid`) — plan rotation                                                                                            |
| V10 OAuth and OIDC                      | Not used                                                                                                                                                                                                             | —                                                              | N/A                                                                                                                                                      |
| V11 Cryptography                        | Node `crypto` only (scrypt, HMAC-SHA256, `randomBytes`)                                                                                                                                                              | —                                                              | Low                                                                                                                                                      |
| V12 Secure Communication                | HTTPS + HSTS via Render/Cloudflare; Postgres connection inside Render                                                                                                                                                | live headers                                                   | Confirm DB TLS on managed Postgres when moving plans                                                                                                     |
| V13 Configuration                       | Env validated at start (zod), secrets only in env, `.env` never committed (history scanned 30 Nov), `.env.example` placeholders; Docker generates an ephemeral demo secret                                           | `config/env.ts`, `docker/entrypoint.sh`                        | `/api/v1/health` discloses AI configured + model name (minor); demo flags on in production                                                               |
| V14 Data Protection                     | Personal data: names, phone numbers, balances, transaction text; Gemini receives dictated text (may include customer names spoken) and product/godown names                                                          | `modules/voice/extractor.ts`                                   | **No data export, retention or deletion process; Gemini free tier may use content to improve Google products — use a paid tier before real data**        |
| V15 Secure Coding and Architecture      | Strict TypeScript, type-aware ESLint, deterministic posting core separate from AI                                                                                                                                    | repo config                                                    | No dependency vulnerability scanning in CI (no CI)                                                                                                       |
| V16 Security Logging and Error Handling | pino JSON logs with request IDs; cookies/authorization redacted; client errors never include stacks or SQL                                                                                                           | `lib/logger.ts`, `middleware/errorHandler.ts`                  | No security event log (logins, failed logins, role changes, voids viewable by owner), no alerting, logs only in Render console with platform retention   |
| V17 WebRTC                              | Not used (Live mode disabled)                                                                                                                                                                                        | —                                                              | N/A                                                                                                                                                      |

## Other areas requested

- **Secret management:** Render env vars; no secret in Git (history scanned). Rotate the Gemini key that is currently used by the public demo before any pilot. JWT secret generated by Render; rotation would log everyone out (acceptable).
- **Backups / restore:** none tested; free Render Postgres is time-limited (check Render's current terms) — **P0** to move to a paid plan with automated backups and run a restore drill.
- **Third-party integrations:** Google Gemini (text processing; server-side key), Render (hosting, data storage), Cloudflare (Render edge), Wispr Flow (runs on the user's device; BoltaBiz receives only typed text), WhatsApp (user opens a link; no API).

## Privacy-readiness questions — India's Digital Personal Data Protection framework

These are questions to answer with legal advice; they are not a compliance assessment.

1. **Roles:** For each data category (BoltaBiz users; the business's customers and suppliers), is BoltaBiz a Data Fiduciary or a Data Processor acting for the business? What do our customer terms say?
2. **Notice and consent:** What notice do users get at sign-up (what data, purpose, how to withdraw, how to complain)? Is it available in Hindi and English? Do businesses have a basis to store their customers' names, phones and dues, and to message them on WhatsApp?
3. **Purpose limitation and minimisation:** Do we store only what bookkeeping and reminders need? Should dictated text sent to Gemini be stored at all (today: not stored by BoltaBiz beyond transaction notes)?
4. **Processors and transfers:** Which processors handle personal data (Render, Google Gemini, Cloudflare)? Where is data stored and processed? Do our contracts and the providers' terms (paid vs free tiers) meet our obligations, including any restrictions on transfer outside India?
5. **Rights of data principals:** How does a user or a business's customer request access, correction, erasure or grievance redressal? Who responds, within what time? Can we export and delete one business's data completely?
6. **Retention:** How long do we keep transactions, ledgers, reminders and logs after a business leaves? Note the tension with append-only accounting history and tax record-keeping.
7. **Security safeguards:** Are backups encrypted? Who can access production data? Is access logged?
8. **Breach response:** Who decides a breach occurred, and how do we notify affected users and the Data Protection Board within the required timelines? Is there a written runbook?
9. **Children's data:** Could any user or party be a minor? (Unlikely for business owners; confirm.)
10. **Grievance contact:** Who is the published contact for privacy complaints?
11. **WhatsApp:** Do customers' opt-outs and consents (already stored) meet what we promise in our notice?
12. **AI:** Do we tell users that dictated text is processed by Google's AI service, and allow opting out (manual entry exists)?
