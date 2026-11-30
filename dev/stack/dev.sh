#!/usr/bin/env bash
# Studio's dev server against the local stack: pnpm stack:dev
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
load_stack_env
rpc_healthy "$STELLAR_RPC_URL" || die "The local Stellar network is not answering at $STELLAR_RPC_URL. Run: pnpm stack:up"
export NEXT_PUBLIC_STELLAR_NETWORK=local
cd "$ROOT" && exec pnpm --filter web exec next dev -p "${STACK_STUDIO_PORT:-3000}"
