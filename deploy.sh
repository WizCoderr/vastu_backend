#!/usr/bin/env bash
# Deploy the API on the VPS with PM2 (no Docker).
#   ./deploy.sh              -> deploy origin/master
#   ./deploy.sh <commit-sha> -> deploy that exact commit (CI passes the tested sha)
# One-time server setup: docs/deployment-guide.md
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
# Non-interactive shells (CI over SSH, PM2 on boot) do not load ~/.bashrc.
export PATH="$HOME/.local/node/bin:$HOME/.bun/bin:$PATH"

TARGET_REF="${1:-origin/master}"

if [ ! -f .env ]; then
  echo "ERROR: .env is missing. Create it from .env.example before deploying."
  exit 1
fi

for bin in bun pm2; do
  command -v "$bin" >/dev/null || { echo "ERROR: $bin is not installed (see docs/deployment-guide.md)."; exit 1; }
done

echo "==> Deploying vastu_backend (${TARGET_REF})..."
git fetch origin master
# Only tracked files are reset: .env, uploads/, storage/, logs/ and .wwebjs_auth/ are kept.
git reset --hard "${TARGET_REF}"

if ! grep -q '^PAYU_MERCHANT_KEY_PROD=.\+' .env && ! grep -q '^PAYU_MERCHANT_KEY=.\+' .env; then
  echo "WARNING: No PayU merchant key found in .env; payments will fail until credentials are set."
fi

echo "==> Installing dependencies..."
# Chromium comes from the system (PUPPETEER_EXECUTABLE_PATH in .env), not a per-install download.
PUPPETEER_SKIP_DOWNLOAD=true bun install --frozen-lockfile --production

echo "==> Generating Prisma client and syncing MongoDB schema..."
./node_modules/.bin/prisma generate
if ! ./node_modules/.bin/prisma db push --skip-generate; then
  echo "WARNING: prisma db push failed; continuing (check Atlas network access / TLS)."
fi

echo "==> (Re)starting the API with PM2..."
pm2 startOrReload ecosystem.config.cjs --update-env
pm2 save

echo "==> Checking API health..."
curl -fsS --retry 20 --retry-delay 3 --retry-all-errors -o /dev/null http://127.0.0.1:3030/health

# Bun's download cache only grows; old package versions are never needed again.
rm -rf ~/.bun/install/cache

echo "==> vastu_backend deployed successfully ($(git rev-parse --short HEAD))."
