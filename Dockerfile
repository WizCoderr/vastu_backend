# syntax=docker/dockerfile:1

FROM oven/bun:1.4.4-slim AS base
WORKDIR /app
ENV NODE_ENV=production \
    PUPPETEER_SKIP_DOWNLOAD=true \
    PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

# chromium: whatsapp-web.js (apt pulls in every shared lib it needs)
# openssl:  Prisma query/schema engines
# uid 101 / gid 102 match the previous image, so existing volumes stay writable
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates openssl chromium fonts-liberation \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --system --gid 102 vastu \
    && useradd --system --uid 101 --gid vastu --create-home vastu \
    && chown vastu:vastu /app

FROM base AS deps
RUN --mount=type=bind,source=package.json,target=package.json \
    --mount=type=bind,source=bun.lock,target=bun.lock \
    --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production

FROM base
COPY --chown=vastu:vastu --from=deps /app/node_modules ./node_modules
COPY --chown=vastu:vastu package.json ./
COPY --chown=vastu:vastu prisma ./prisma
COPY --chown=vastu:vastu src ./src
COPY --chmod=755 docker/entrypoint-api.sh /entrypoint-api.sh

# DATABASE_URL is only needed to parse the schema; generate never connects
RUN DATABASE_URL="mongodb://localhost:27017/vastu" ./node_modules/.bin/prisma generate \
    && rm -rf /root/.cache \
    && mkdir -p storage/invoices uploads .wwebjs_auth \
    && chown -R vastu:vastu src/generated storage uploads .wwebjs_auth

USER vastu
EXPOSE 3030

HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD bun -e "fetch('http://127.0.0.1:3030/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/entrypoint-api.sh"]
CMD ["bun", "run", "src/index.ts"]
