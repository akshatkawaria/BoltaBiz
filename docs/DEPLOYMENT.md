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

## Production container (any Docker host)

`Dockerfile` builds one image that serves the API and the built web app on one port. On start it
applies pending migrations (`prisma migrate deploy`, idempotent) and then starts the server.

```bash
docker build -t boltabiz .
docker run -p 4000:4000 -e DATABASE_URL=... -e JWT_SECRET=... -e GEMINI_API_KEY=... boltabiz
```

- Runs as a non-root user; `HEALTHCHECK` polls `/api/v1/health`.
- `.dockerignore` keeps `.env` files, `node_modules` and build output out of the image.
- Listens on `API_PORT`, or on `PORT` when a platform assigns one (Render, Railway, Fly, Cloud Run).
- Responses are gzip-compressed; fingerprinted `/assets/*` are cached for a year (immutable) and
  `index.html` is always revalidated, so a new deploy shows up immediately.

### First owner and logins

Production uses **phone + password** login; demo login is off unless `DEMO_LOGIN_ENABLED=true`.
Create the first business and its owner once, against the production database:

```bash
BUSINESS_NAME="Lakshmi Grain Store" OWNER_NAME="Lakshmi Devi" OWNER_PHONE=9123456780 \
OWNER_PASSWORD='a long passphrase' pnpm --filter @boltabiz/api create-owner
```

In a container: `docker exec -e BUSINESS_NAME=... -e OWNER_PASSWORD=... <container> sh -c
"cd apps/api && npx tsx --conditions=source prisma/create-owner.ts"`. It applies migrations, creates
the business with the standard units (kg, quintal, bori, katta) and one godown, and is safe to run
again. The password is read from the environment so it stays out of shell history.

Then, in the app: **Setup → Products / Parties / Godowns** for master data, and **Setup → Team &
passwords** to add staff (each with their own password) and to change passwords. Passwords are
stored as scrypt hashes; a wrong phone and a wrong password get the same answer, and login attempts
are rate-limited.

### Everything on one machine with Docker Compose

```bash
JWT_SECRET=$(openssl rand -hex 32) docker compose --profile app up -d --build
```

Starts Postgres and the app at http://127.0.0.1:4000 (`pnpm db:up` still starts only Postgres).
This stack serves plain HTTP on localhost, so it sets `COOKIE_SECURE=false`; behind HTTPS leave
`COOKIE_SECURE` unset (secure cookies are the production default).

### Render (Blueprint)

`render.yaml` describes a Docker web service plus a managed PostgreSQL 16. Creating a Blueprint from
the repository in a Render account provisions both; `JWT_SECRET` is generated, `GEMINI_API_KEY` is
entered in the dashboard. Demo login is off by default.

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
