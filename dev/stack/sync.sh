#!/usr/bin/env bash
# One indexer pass against the running Studio: pnpm stack:sync
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
load_stack_env
URL="http://127.0.0.1:${STACK_STUDIO_PORT:-3000}"
http_ok "$URL/api/ops/liveness" || die "Studio is not running at $URL. Start it with: pnpm stack:dev"
curl -fsS -m 120 -H "Authorization: Bearer $CRON_SECRET" "$URL/api/sync" || die "The sync failed. Studio's terminal shows why."
echo
