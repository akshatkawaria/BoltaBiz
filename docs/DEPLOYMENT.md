# Deployment options

Nothing has been deployed. This compares the options for the hackathon and recommends one.

## What the app needs

- One Node.js 22 process (API, which can also serve the built web app: `--serve-web`).
- PostgreSQL 16 with three migrations applied (`prisma migrate deploy`).
- Outbound HTTPS to the Gemini API, and the key as a server-side secret.
- Wispr Flow runs on the **presenter's computer** regardless of where the app is hosted; it only
  needs a browser text field.

## Recommendation: run it on the demo laptop

**Primary:** `pnpm demo:reset --yes` and `pnpm demo:start` on the presenter's Windows laptop
([setup guide](WINDOWS_SETUP.md)).

- Fewest moving parts: no public URL, no hosting account, no cold starts, no shared data.
- Only Gemini needs internet; if the venue network fails, the manual-entry fallback still works.
- Already verified end to end in this mode (production build, single process, Hindi and English,
  desktop and mobile widths).

## Backup: one cloud web service plus managed Postgres

If judges need a link, use a platform that runs a long-lived Node process with a managed Postgres,
for example **Render** (Web Service + Render Postgres) or **Railway**. Keep app and API on one
service so cookies stay same-origin.

| Setting              | Value                                                                                                                                                                          |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build command        | `corepack enable && pnpm install --frozen-lockfile && pnpm build`                                                                                                              |
| Pre-deploy / release | `pnpm --filter @boltabiz/api db:deploy`                                                                                                                                        |
| Start command        | `node apps/api/dist/server.js --serve-web`                                                                                                                                     |
| Environment          | `NODE_ENV=production`, `DATABASE_URL` (from the platform), `JWT_SECRET` (random), `GEMINI_API_KEY` (secret), `TRUST_PROXY=1`, `DEMO_LOGIN_ENABLED=true` only for a judged demo |

Notes:

- In production, session cookies are `Secure`, so the platform's HTTPS URL is required.
- With `DEMO_LOGIN_ENABLED=true` anyone with the link can log in as the demo owner and change demo
  data. Share the link privately and turn it off afterwards.
- `demo:reset` refuses to run when `NODE_ENV=production`; to load demo data into a hosted database
  run it from your laptop with `DEMO_DATABASE_URL` pointing at that database.
- Not recommended: splitting the web app onto a static host (e.g. Vercel) and the API elsewhere.
  That needs CORS and cross-site cookies, which the current same-origin design avoids.

**Approval needed before any of this is done.** No account, URL or secret has been created.
