#!/usr/bin/env bash
# One command for a working Pactwright on your machine:
#
#   pnpm stack:up
#
# Starts Postgres and a private Stellar network in Docker, deploys a test USDC, the pact contract
# and ReceiptAnchor to it, migrates the database, writes dev/stack/.state/studio.env, and (when a
# Pactwright-Kit checkout is next to this repo) builds and starts the verifier. Then:
#
#   pnpm stack:demo     # open a pact on the local chain and index it
#   pnpm stack:dev      # Studio at http://localhost:3000, against the stack
#   pnpm stack:down     # stop everything and delete its data
#
# Nothing touches testnet, and the stellar CLI's keys live in dev/stack/.state, not in your keystore.
#
# Variables: STACK_POSTGRES_PORT (55432), STACK_STELLAR_PORT (8000), STACK_VERIFIER_PORT (8787),
# STACK_KIT_DIR (../pactwright-kit), STACK_SKIP_VERIFIER=1, VERIFIER_LLM_API_KEY, VERIFIER_PROVIDER,
# VERIFIER_MODEL.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
STATE="$HERE/.state"
# shellcheck source=lib.sh
source "$HERE/lib.sh"

need docker "Install Docker Desktop, OrbStack or colima, and start it."
need stellar "Install the Stellar CLI 28.x: https://developers.stellar.org/docs/tools/cli/install-cli"
need pnpm "Install pnpm: https://pnpm.io/installation"
need curl "Install curl."
docker info >/dev/null 2>&1 || die "Docker is installed but not running. Start it and run this again."
COMPOSE="$(compose_command)" || die "Docker Compose is missing. Install the compose plugin or docker-compose."
[ -d "$ROOT/node_modules" ] || die "Dependencies are not installed. Run: pnpm install"

mkdir -p "$STATE/stellar" "$STATE/wasm"
export STACK_POSTGRES_PORT="${STACK_POSTGRES_PORT:-55432}"
export STACK_STELLAR_PORT="${STACK_STELLAR_PORT:-8000}"
export STACK_VERIFIER_PORT="${STACK_VERIFIER_PORT:-8787}"
RPC="http://127.0.0.1:${STACK_STELLAR_PORT}/rpc"
FRIENDBOT="http://127.0.0.1:${STACK_STELLAR_PORT}/friendbot"
DB="postgres://pactwright:pactwright@127.0.0.1:${STACK_POSTGRES_PORT}/pactwright"

for port in "$STACK_POSTGRES_PORT" "$STACK_STELLAR_PORT"; do
  # A port held by this stack's own containers is fine: running `up` twice restarts the chain.
  if port_in_use "$port" && ! own_port "$port"; then
    die "Port $port is already in use by something else. Free it, or choose another with STACK_POSTGRES_PORT / STACK_STELLAR_PORT."
  fi
done

step "Starting Postgres and a local Stellar network"
# The chain keeps nothing between runs, so start it fresh: contract IDs from an older run would be dead.
$COMPOSE -f "$HERE/docker-compose.yml" rm -sf stellar >/dev/null 2>&1 || true
$COMPOSE -f "$HERE/docker-compose.yml" up -d postgres stellar >/dev/null

wait_for "Postgres" 60 bash -c "$COMPOSE -f '$HERE/docker-compose.yml' exec -T postgres pg_isready -U pactwright -d pactwright >/dev/null 2>&1"
wait_for "Stellar RPC (first start takes about a minute)" 240 rpc_healthy "$RPC"
wait_for "friendbot" 180 friendbot_ready "$FRIENDBOT"

step "Creating accounts"
rm -rf "$STATE/stellar"; mkdir -p "$STATE/stellar"
sc network add local --rpc-url "$RPC" --network-passphrase "$LOCAL_PASSPHRASE" >/dev/null
for name in admin anchorer verifier buyer seller; do
  sc keys generate "$name" --network local --fund >/dev/null 2>&1 || die "Could not create and fund the '$name' account on the local network."
done
ADMIN="$(sc keys address admin)"
VERIFIER_HEX="$(public_key_hex "$(sc keys address verifier)")"

step "Fetching contracts"
fetch_verified "$STATE/wasm/pact.wasm" "$PACT_WASM_URL" "$PACT_WASM_SHA256"
fetch_verified "$STATE/wasm/receipt_anchor.wasm" "$ANCHOR_WASM_URL" "$ANCHOR_WASM_SHA256"

step "Deploying test USDC, the pact contract and ReceiptAnchor"
USDC="$(sc contract asset deploy --asset "USDC:$ADMIN" --network local --source admin 2>/dev/null)" || die "Could not deploy the test USDC asset contract."
PACT="$(sc contract deploy --wasm "$STATE/wasm/pact.wasm" --network local --source admin -- \
  --admin "$ADMIN" --token "$USDC" --verifier "$VERIFIER_HEX" --max_pact_ledgers 100000 2>/dev/null)" || die "Could not deploy the pact contract."
ANCHOR="$(sc contract deploy --wasm "$STATE/wasm/receipt_anchor.wasm" --network local --source admin 2>/dev/null)" || die "Could not deploy ReceiptAnchor."
sc contract invoke --id "$ANCHOR" --network local --source admin -- initialize --merchant "$(sc keys address anchorer)" >/dev/null 2>&1 \
  || die "Could not initialize ReceiptAnchor."
START_LEDGER="$(latest_ledger "$RPC")"

step "Writing configuration and migrating the database"
cat > "$STATE/studio.env" <<ENV
# Written by dev/stack/up.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Local network only; safe to delete.
DATABASE_URL=$DB
STELLAR_NETWORK=local
STELLAR_NETWORK_PASSPHRASE="$LOCAL_PASSPHRASE"
STELLAR_RPC_URL=$RPC
PACT_CONTRACT_ID=$PACT
RECEIPT_ANCHOR_ID=$ANCHOR
USDC_SAC_ID=$USDC
INDEX_START_LEDGER=$START_LEDGER
ANCHORER_SECRET=$(sc keys show anchorer)
CRON_SECRET=local-stack-cron-secret
VERIFIER_URL=http://127.0.0.1:${STACK_VERIFIER_PORT}
ENV
chmod 600 "$STATE/studio.env"
(cd "$ROOT" && DATABASE_URL="$DB" pnpm -s db:migrate >/dev/null) || die "Database migration failed. Run it yourself to see why: DATABASE_URL=$DB pnpm db:migrate"

VERIFIER_NOTE="not started"
KIT="${STACK_KIT_DIR:-$ROOT/../pactwright-kit}"
if [ "${STACK_SKIP_VERIFIER:-}" = "1" ]; then
  VERIFIER_NOTE="skipped (STACK_SKIP_VERIFIER=1)"
elif [ ! -f "$KIT/services/verifier/Dockerfile" ]; then
  VERIFIER_NOTE="skipped: no Pactwright-Kit checkout at $KIT (clone it there, or set STACK_KIT_DIR)"
else
  step "Building and starting the verifier (the first build takes a few minutes)"
  # Idempotent: the database survives between runs in the stack's volume.
  $COMPOSE -f "$HERE/docker-compose.yml" exec -T postgres psql -U pactwright -d pactwright -tAc "SELECT 1 FROM pg_database WHERE datname='verifier'" 2>/dev/null | grep -q 1 \
    || $COMPOSE -f "$HERE/docker-compose.yml" exec -T postgres psql -U pactwright -d pactwright -qc "CREATE DATABASE verifier" >/dev/null 2>&1 \
    || die "Could not create the verifier's database in the stack's Postgres."
  export STACK_KIT_DIR="$(cd "$KIT" && pwd)" STACK_PACT_CONTRACT_ID="$PACT" STACK_VERIFIER_SECRET="$(sc keys show verifier)"
  if $COMPOSE -f "$HERE/docker-compose.yml" --profile verifier up -d --build verifier >"$STATE/verifier-build.log" 2>&1 \
     && wait_quietly 90 http_ok "http://127.0.0.1:${STACK_VERIFIER_PORT}/health"; then
    VERIFIER_NOTE="http://127.0.0.1:${STACK_VERIFIER_PORT}/health"
    [ -n "${VERIFIER_LLM_API_KEY:-}" ] || VERIFIER_NOTE="$VERIFIER_NOTE (no model key: it serves /health and envelopes, but cannot judge a delivery; set VERIFIER_LLM_API_KEY)"
  else
    # The rest of the stack is useful without it, so this is a warning, not a failure.
    VERIFIER_NOTE="FAILED to start; see $STATE/verifier-build.log and: $COMPOSE -f dev/stack/docker-compose.yml logs verifier"
  fi
fi

cat <<DONE

The stack is up.

  Postgres        $DB
  Stellar RPC     $RPC   (passphrase: $LOCAL_PASSPHRASE)
  Test USDC       $USDC
  pact contract   $PACT
  ReceiptAnchor   $ANCHOR
  Verifier        $VERIFIER_NOTE
  Configuration   dev/stack/.state/studio.env

Next:
  pnpm stack:demo    open a pact on this chain and index it
  pnpm stack:dev     Studio at http://localhost:3000
  pnpm stack:down    stop everything and delete its data
DONE
