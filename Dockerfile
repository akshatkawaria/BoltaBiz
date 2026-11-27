# BoltaBiz production image: one Node process serving the API and the built web app.
#   docker build -t boltabiz .
#   docker run -p 4000:4000 --env-file .env.production boltabiz
# Migrations run at start (idempotent `prisma migrate deploy`), then the server starts.

FROM node:22.12.0-alpine AS build
WORKDIR /app
# Pinned pnpm via npm: the Corepack bundled with this Node release has outdated signing keys.
RUN npm install -g pnpm@10.28.0
# Source first: `pnpm install` runs `prisma generate`, which needs the schema.
COPY . .
RUN pnpm install --frozen-lockfile && pnpm build

FROM node:22.12.0-alpine AS runtime
WORKDIR /app
# The port comes from PORT (set by hosting platforms) or API_PORT; 4000 by default.
ENV NODE_ENV=production
RUN addgroup -S boltabiz && adduser -S boltabiz -G boltabiz
COPY --from=build --chown=boltabiz:boltabiz /app /app
USER boltabiz
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${API_PORT:-${PORT:-4000}}/api/v1/health" >/dev/null || exit 1
CMD ["sh", "-c", "cd apps/api && npx prisma migrate deploy && cd /app && exec node apps/api/dist/server.js --serve-web"]
