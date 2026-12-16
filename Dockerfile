# ── Find me in PSTU ────────────────────────────────────────────────────────
# Multi-stage build for any host that runs a long-lived container:
# Railway, Render, Fly.io, Koyeb, Google Cloud Run, or a plain VPS.
#
# The relay keeps matchmaking state in process memory by design (see README
# §"Why not Vercel"), so it needs ONE process that stays alive — not serverless.
#
#   docker build -t pstu-anon .
#   docker run -p 3000:3000 -e DATABASE_URL=postgres://... -e AUTH_PEPPER=... pstu-anon

# ── 1. dependencies ────────────────────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ── 2. build ───────────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Emit a self-contained server instead of the default .next tree.
ENV NEXT_OUTPUT=standalone
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build

# ── 3. runtime ─────────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME=0.0.0.0

# Run as an unprivileged user.
RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001

# `output: standalone` already bundles the traced server + node_modules.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs
EXPOSE 3000

HEALTHCHECK --interval=20s --timeout=4s --start-period=15s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/api/health || exit 1

CMD ["node", "server.js"]
