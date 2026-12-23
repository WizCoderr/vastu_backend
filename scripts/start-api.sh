#!/usr/bin/env bash
# Started by PM2 (see ecosystem.config.cjs).
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
# Non-interactive shells (CI over SSH, PM2 on boot) do not load ~/.bashrc.
export PATH="$HOME/.local/node/bin:$HOME/.bun/bin:$PATH"

# Never write core dumps: a crashing Chromium (WhatsApp client) dropped a multi-hundred-MB
# core file into the app folder on every crash, which filled the server disk.
ulimit -c 0

mkdir -p storage/invoices uploads logs

exec bun run src/index.ts
