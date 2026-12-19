# Authentication, authorization and multi-tenant isolation (Phase 1A)

This describes what the code does after Phase 1A, branch `phase-1/security-hardening`. Findings
from the Phase 0 audit are in [SECURITY_ASSESSMENT.md](SECURITY_ASSESSMENT.md).

## 1. Environments: demo vs production

`APP_ENV` decides the security defaults. It is resolved the same way by the server, the seed
scripts and the tests (`apps/api/src/config/appEnv.ts`).

| `APP_ENV`     | Used for                                     | Passwordless demo login | Demo data at start                                 | Session cookie                                     |
| ------------- | -------------------------------------------- | ----------------------- | -------------------------------------------------- | -------------------------------------------------- |
| `development` | `pnpm dev`, tests                            | allowed (default on)    | only via `pnpm db:seed`                            | `bb_session`, not Secure                           |
| `demo`        | `docker compose up --build` (set in Compose) | allowed (default on)    | `SEED_DEMO_DATA=true`, only into an empty database | `bb_session`, not Secure (plain HTTP on localhost) |
| `production`  | Real businesses; `render.yaml`               | **refused**             | **refused**                                        | `__Secure-bb_session`, Secure                      |

**Fail closed.** If `APP_ENV` is unset and `NODE_ENV=production`, the app counts as production.
In production the server **refuses to start** (`apps/api/src/config/env.ts`) when any of these is
set:

- `DEMO_LOGIN_ENABLED=true`;
- `SEED_DEMO_DATA=true`;
- `COOKIE_SECURE=false`;
- a `JWT_SECRET` that is the `.env.example` placeholder.

The error names the variable, never its value. In addition:

- `prisma/seed-if-empty.ts` exits with an error in production.
- `demo:reset`, `db:seed` and `resetAllData` refuse to run when either `NODE_ENV` or `APP_ENV` is
  production.
- The container generates a throw-away `JWT_SECRET` only for `demo` and `development`. A
  production container without its own secret does not start.
- `/api/v1/health` shows only up or down in production. AI configuration details are hidden.

Gemini stays optional in every environment. Without `GEMINI_API_KEY`, AI routes return
`AI_UNAVAILABLE` with the reason `AI_NOT_CONFIGURED`, and manual entry works.

## 2. Authentication

- **Password login:**
  - phone and password, stored as scrypt hashes;
  - the same answer and the same hashing work for an unknown phone and a wrong password;
  - rate-limited per client IP.
- **Account lockout:**
  - 5 wrong passwords in a row lock the account for 15 minutes (`users.failedLoginCount`,
    `users.lockedUntil`);
  - while locked, the password is not even checked;
  - a successful login resets the counter.
- **Server-side sessions** (`sessions` table):
  - each login creates a row with a random 128-bit id;
  - the HMAC-signed cookie carries `{ sub: user, bid: business, sid: session }` and an expiry
    (default 12 h);
  - every request needs a valid signature, an existing session row that matches the user and
    business, is not revoked and has not expired, and a current membership. That is one query in
    `middleware/auth.ts`.
- **Logout** revokes the session row, so a copied cookie stops working immediately.
- **Changing your own password** revokes your other sessions and keeps the current one.
- **An owner resetting a member's password** revokes all of that member's sessions.
- **Cookies:**
  - `HttpOnly`, `SameSite=Lax`, path `/api`;
  - in production `Secure`, with the `__Secure-` name prefix, so browsers refuse it over HTTP.
- **Demo login** is used only where enabled (never in production):
  - it signs in **passwordless demo accounts only**; an account with a password always needs it;
  - the demo account list shows only passwordless accounts, so real users' names and phones are
    never listed.
- **Upgrade note:** cookies issued before Phase 1A have no session id. Everyone signs in again
  once after this is deployed.

## 3. Authorization and the tenant boundary

**Rule:** every authenticated request acts on exactly one business, the one in the server-side
session. A business id from the client is never used for authorization.

1. **Deny by default.** In `apps/api/src/app.ts`, after the public `/health` and `/auth`
   routers, every route goes through `requireAuth` and `tenantGuard`. A new route is protected
   without being listed anywhere. An anonymous request to any API path, known or not, gets 401.
2. **The actor comes from the session only.** `requireAuth` puts `{ userId, businessId, role }`
   in `res.locals`. Services take `actorOf(res)`, and `actorOf` throws 401 if there is no actor.
3. **Client-supplied business ids are refused.** `middleware/tenant.ts` answers 400 when the
   request carries any of these:
   - `businessId`, `business_id`, `bid`, `tenantId` or `tenant_id` in the body or query;
   - an `X-Business-Id` or `X-Tenant-Id` header.

   The only legitimate use is choosing a business at login, where membership is checked.

4. **Scoped queries.** Every service reads and writes with the session's `businessId`:
   `where: { businessId, … }` or the compound key `businessId_id`. Updates by primary key happen
   only after a business-scoped lookup in the same transaction. This was checked with a scan of
   every Prisma call in `apps/api/src/modules`.
5. **Related records are validated before posting.** The posting engine loads parties, items,
   units and godowns scoped to the business, and allocations lock and check bills and payments of
   the same business, party and side. 30 composite foreign keys `(businessId, x) → (businessId,
id)` make a cross-business reference impossible at the database level.
6. **Signed preview tokens are bound to the business and user.** A preview token from Business B
   cannot be confirmed by Business A, which is tested.
7. **Assistant conversations** are stored per business, user and id. Another user or business
   gets "expired or not found".
8. **Roles:** OWNER-only actions (voids, settings, terms, team, allocations, overrides) are
   checked in the routes or services.

## 4. Security test coverage

| Test file (apps/api/test/…)                                                      | What it proves                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `integration/api/tenant-isolation.test.ts`                                       | Lists **every route** from Express itself and fails if a protected route has no cross-business case. For all of them: 401 without a session. As Business A's OWNER, with Business B's real ids, across GET, POST, PUT, PATCH and DELETE: every B id is refused with 4xx; lists answer 200 without B's ids or names; no 5xx; a full snapshot of B's data (business, parties, items, sizes, units, godowns, transactions, lines, movements, stock, ledger, allocations, due-date changes, audits, reminders, follow-ups, members) is unchanged. Also: B's stolen preview tokens can't be confirmed by A; edited, unsigned or incomplete session tokens are refused; client `businessId` in body, query or header is refused; logging in to a business you don't belong to fails. Positive controls show the ids are real and the leak detector works. |
| `integration/api/session-security.test.ts`                                       | Logout revokes the session (a replayed cookie gets 401); password changes and owner resets revoke sessions; an expired session row is refused; `__Secure-`, Secure, HttpOnly and SameSite cookie in HTTPS mode; lockout after 5 failures and reset on success; unknown phone vs wrong password give the same answer; demo login is passwordless-only, never lists real users, and is 404 when disabled                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `env.test.ts`                                                                    | Demo and production defaults; production refuses demo login, demo data, insecure cookies and the placeholder secret; NODE_ENV=production without APP_ENV counts as production; Gemini optional                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `integration/api/auth.test.ts`, `password-auth.test.ts`, `unit/security.test.ts` | Existing login, token, cookie parsing and role checks                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `integration/api/assistant-chat.test.ts`                                         | Conversations can't be used by another user or business                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## 5. Database changes (migration `20261219100000_auth_sessions_lockout`)

The migration is additive only. No existing column or row is changed or removed.

- `users.failedLoginCount INTEGER NOT NULL DEFAULT 0` (CHECK ≥ 0) and `users.lockedUntil
TIMESTAMP NULL`.
- New table `sessions`:
  - columns `id` (random), `userId`, `businessId`, `createdAt`, `expiresAt` (CHECK after
    `createdAt`) and `revokedAt`;
  - indexes on `userId` and `expiresAt`;
  - foreign keys to `users` and `businesses` (cascade, since sessions are not business history).
- Expired sessions older than 7 days are pruned for a user when they log in.

## 6. Remaining limitations and risks

- **No OTP or self-service recovery.** An owner can reset staff passwords; an owner who forgets
  their own needs operator help.
- **The per-IP login limit and the AI rate limits are in memory.** That's fine on one instance;
  move them to PostgreSQL before running several.
- **A lockout can be triggered by someone who knows an owner's phone number** (15-minute denial
  of login). OTP or a CAPTCHA would mitigate it.
- **No PostgreSQL row-level security yet.** Isolation is enforced by the application and composite
  foreign keys, and proven by the route matrix. RLS remains optional defence in depth.
- **No general audit log** of non-financial owner actions (settings, team, terms); financial
  history is append-only.
- **Operational P0 items are outside this code change:**
  - backups and a restore drill;
  - a paid PostgreSQL plan;
  - a paid Gemini tier and a new key;
  - CI;
  - error monitoring.
