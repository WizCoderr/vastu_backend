#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

TARGET_REF="${1:-origin/master}"

if [ ! -f .env ]; then
  echo "ERROR: .env is missing. Create it from .env.example before deploying."
  exit 1
fi

echo "==> Deploying vastu_backend (${TARGET_REF})..."
git fetch origin master
git reset --hard "${TARGET_REF}"

if ! grep -q '^PAYU_MERCHANT_KEY_PROD=.\+' .env && ! grep -q '^PAYU_MERCHANT_KEY=.\+' .env; then
  echo "WARNING: No PayU merchant key found in .env; payments will fail until credentials are set."
fi

docker compose up -d --build

docker image prune -f || true
docker builder prune -f --filter until=72h || true

echo "==> Checking API health..."
curl -fsS --retry 20 --retry-delay 6 --retry-all-errors -o /dev/null https://api.vastuarunsharma.com/health

echo "==> vastu_backend deployed successfully ($(git rev-parse --short HEAD))."
