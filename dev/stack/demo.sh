#!/usr/bin/env bash
# Opens one escrow pact on the local chain and indexes it, so Studio has something real to show:
#
#   pnpm stack:demo
#
# The buyer locks 1 test USDC with a verdict deadline a few ledgers away and silence = refund, so a
# minute later the pact is releasable and the pact page's release clock has something to say.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
# shellcheck source=lib.sh
source "$HERE/lib.sh"
load_stack_env

rpc_healthy "$STELLAR_RPC_URL" || die "The local Stellar network is not answering at $STELLAR_RPC_URL. Run: pnpm stack:up"

ADMIN="$(sc keys address admin)"
BUYER="$(sc keys address buyer)"
SELLER="$(sc keys address seller)"

step "Giving the buyer test USDC"
for who in buyer seller; do
  # Already having the trustline is fine; anything else that fails will surface at the mint or the open.
  sc tx new change-trust --source "$who" --network local --line "USDC:$ADMIN" >/dev/null 2>&1 || true
done
sc contract invoke --id "$USDC_SAC_ID" --network local --source admin -- mint --to "$BUYER" --amount 100000000 >/dev/null 2>&1 \
  || die "Could not mint test USDC to the buyer."

step "Opening a pact"
NOW="$(latest_ledger "$STELLAR_RPC_URL")"
NONCE="$(date +%s)$((RANDOM % 1000))"
CONDITION_HASH="$(printf 'demo condition %s' "$NONCE" | { command -v sha256sum >/dev/null 2>&1 && sha256sum || shasum -a 256; } | cut -d' ' -f1)"
PARAMS="$(cat <<JSON
{"buyer":"$BUYER","seller":"$SELLER","cap":"10000000","nonce":$NONCE,"condition_hash":"$CONDITION_HASH","meter":"None","silence":1,"verdict_deadline":$((NOW + 12)),"settle_deadline":$((NOW + 60))}
JSON
)"
OUT="$(sc contract invoke --id "$PACT_CONTRACT_ID" --network local --source buyer -- open --params "$PARAMS" 2>&1)" \
  || die "The contract refused to open the pact: $(printf '%s' "$OUT" | tail -1)"
PACT_ID="$(printf '%s' "$OUT" | tail -1 | tr -d '"')"
[[ "$PACT_ID" =~ ^[0-9a-f]{64}$ ]] || die "The pact opened, but its ID could not be read from: $OUT"

step "Indexing it"
if http_ok "http://127.0.0.1:${STACK_STUDIO_PORT:-3000}/api/ops/liveness"; then
  curl -fsS -m 60 -H "Authorization: Bearer $CRON_SECRET" "http://127.0.0.1:${STACK_STUDIO_PORT:-3000}/api/sync" >/dev/null \
    && INDEXED="indexed" || INDEXED="NOT indexed: /api/sync failed; open it again after Studio syncs"
else
  INDEXED="not indexed yet: Studio is not running. Start it with: pnpm stack:dev, then run pnpm stack:sync"
fi

cat <<DONE

Opened pact $PACT_ID
  1.00 test USDC locked by $BUYER
  verdict deadline: ledger $((NOW + 12)) (about a minute away), then anyone can release it
  $INDEXED

  http://localhost:${STACK_STUDIO_PORT:-3000}/pact/$PACT_ID
DONE
