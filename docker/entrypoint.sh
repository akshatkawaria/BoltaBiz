#!/bin/sh
# Container start: secret for the demo, migrations, demo data (only into an empty database),
# then one Node process serving the API and the built web app.
set -e

# Only demo/development containers may invent a secret (also replacing the .env.example
# placeholder). Production is left as configured: without a real JWT_SECRET, or with the
# placeholder, the server refuses to start and says which (fail closed).
if [ "${APP_ENV:-}" = "demo" ] || [ "${APP_ENV:-}" = "development" ]; then
  case "${JWT_SECRET:-}" in ''|change-me*) JWT_SECRET='' ;; esac
fi
if [ -z "${JWT_SECRET:-}" ] && { [ "${APP_ENV:-}" = "demo" ] || [ "${APP_ENV:-}" = "development" ]; }; then
  # Demo only: a fresh random signing secret on every start (sessions end when the container
  # restarts). For a real deployment set JWT_SECRET to your own long random value.
  JWT_SECRET="$(node -e "process.stdout.write(require('node:crypto').randomBytes(48).toString('base64url'))")"
  export JWT_SECRET
  echo "[boltabiz] JWT_SECRET not set: generated an ephemeral demo-only signing secret."
fi

if [ -z "${GEMINI_API_KEY:-}" ] || [ "${GEMINI_API_KEY}" = "your_key_here" ]; then
  echo "[boltabiz] GEMINI_API_KEY not set: the app runs; AI voice understanding shows 'AI not available'."
fi

cd /app/apps/api
echo "[boltabiz] Applying database migrations..."
npx --no-install prisma migrate deploy

if [ "${SEED_DEMO_DATA:-false}" = "true" ]; then
  echo "[boltabiz] Loading demo data if the database is empty..."
  npx --no-install tsx --conditions=source prisma/seed-if-empty.ts
fi

cd /app
exec node apps/api/dist/server.js --serve-web
