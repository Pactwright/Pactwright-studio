# Shared by the dev/stack scripts. Sourced, not run.

LOCAL_PASSPHRASE="Standalone Network ; February 2017"

# The pact contract is the released build; ReceiptAnchor is the vendored Accensa build pinned in
# Pactwright-contracts. Both are checked against these hashes before they are deployed.
PACT_WASM_URL="https://github.com/Pactwright/Pactwright-contracts/releases/download/v0.1.0-rc.1/pactwright_pact.wasm"
PACT_WASM_SHA256="748b5dbcc800d8cd3bdaf4b24555bfa8e3659cdefb60888791fb9a086b35d1a4"
ANCHOR_WASM_URL="https://raw.githubusercontent.com/Pactwright/Pactwright-contracts/c922bd0/vendor/wasm/receipt_anchor.wasm"
ANCHOR_WASM_SHA256="d7ec929b1f678d1f26f98dd803a566a44502ce7ddb890613612007166061f31e"

step() { printf '\n==> %s\n' "$*"; }
die() { printf '\nerror: %s\n' "$*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is not installed. $2"; }

compose_command() {
  if docker compose version >/dev/null 2>&1; then echo "docker compose"
  elif command -v docker-compose >/dev/null 2>&1; then echo "docker-compose"
  else return 1; fi
}

# The stellar CLI with its keys and networks kept inside this repo, never in ~/.config/stellar.
sc() { stellar --config-dir "$STATE/stellar" "$@"; }

# True when something accepts connections on that port of this machine. Node is already required (pnpm).
port_in_use() {
  node -e 'const s=require("node:net").connect(Number(process.argv[1]),"127.0.0.1");s.once("connect",()=>{s.destroy();process.exit(0)});s.once("error",()=>process.exit(1));setTimeout(()=>process.exit(1),1500)' "$1" 2>/dev/null
}
own_port() { docker ps --filter "label=com.docker.compose.project=pactwright-stack" --format '{{.Ports}}' | grep -q ":$1->"; }
http_ok() { curl -fsS -m 5 -o /dev/null "$1" 2>/dev/null; }
rpc_call() { curl -fsS -m 5 -X POST "$1" -H 'content-type: application/json' -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"$2\"}" 2>/dev/null; }
rpc_healthy() { rpc_call "$1" getHealth | grep -q '"status":"healthy"'; }
latest_ledger() { rpc_call "$1" getLatestLedger | sed -n 's/.*"sequence":\([0-9]*\).*/\1/p'; }
# Friendbot answers 400 for a malformed address once it is serving, and 502 before that.
friendbot_ready() { [ "$(curl -s -m 5 -o /dev/null -w '%{http_code}' "$1?addr=invalid")" = "400" ]; }

# wait_for <what> <seconds> <command...>: polls every 2 s, prints progress, dies with the name of what never came up.
wait_for() {
  local what="$1" limit="$2"; shift 2
  local waited=0
  printf '    waiting for %s ' "$what"
  until "$@"; do
    [ "$waited" -ge "$limit" ] && { printf '\n'; die "$what did not come up within ${limit} s. Check: docker ps, and the container's logs."; }
    sleep 2; waited=$((waited + 2)); printf '.'
  done
  printf ' ready\n'
}
wait_quietly() { local limit="$1"; shift; local waited=0; until "$@"; do [ "$waited" -ge "$limit" ] && return 1; sleep 2; waited=$((waited + 2)); done; }

sha256_of() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

# fetch_verified <path> <url> <sha256>: downloads unless a file with the right hash is already there.
fetch_verified() {
  local path="$1" url="$2" want="$3"
  if [ -f "$path" ] && [ "$(sha256_of "$path")" = "$want" ]; then return 0; fi
  curl -fsSL -m 120 -o "$path.part" "$url" || die "Could not download $url. Check your connection."
  local got; got="$(sha256_of "$path.part")"
  [ "$got" = "$want" ] || { rm -f "$path.part"; die "$(basename "$path") has the wrong hash ($got, expected $want). Refusing to deploy it."; }
  mv "$path.part" "$path"
}

# A G… address as 64 hex characters, which is how the pact contract takes its verifier key.
public_key_hex() {
  (cd "$ROOT/apps/web" && node -e 'const {StrKey}=require("@stellar/stellar-sdk");process.stdout.write(Buffer.from(StrKey.decodeEd25519PublicKey(process.argv[1])).toString("hex"))' "$1")
}

# Loads dev/stack/.state/studio.env into the environment, or says how to create it.
load_stack_env() {
  [ -f "$STATE/studio.env" ] || die "The stack is not up: dev/stack/.state/studio.env is missing. Run: pnpm stack:up"
  set -a; # shellcheck disable=SC1091
  source "$STATE/studio.env"; set +a
}
