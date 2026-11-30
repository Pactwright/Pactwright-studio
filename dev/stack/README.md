# Local stack

A working Pactwright on your machine, with nothing pointed at testnet.

```bash
pnpm install
pnpm stack:up      # Postgres, a private Stellar network, the contracts, and the verifier
pnpm stack:dev     # Studio at http://localhost:3000, in a second terminal
pnpm stack:demo    # open a pact on the local chain and index it
pnpm stack:down    # stop everything and delete its data
```

You need Docker (running), the [Stellar CLI](https://developers.stellar.org/docs/tools/cli/install-cli)
28.x, pnpm and curl. The first `stack:up` downloads about 1.5 GB of images and takes a few minutes;
later runs take about a minute.

## What `stack:up` does

1. Starts Postgres on port 55432 and `stellar/quickstart --local` on port 8000 (Soroban RPC at `/rpc`,
   friendbot at `/friendbot`). Both listen on 127.0.0.1 only.
2. Creates and funds five accounts: `admin`, `anchorer`, `verifier`, `buyer`, `seller`.
3. Deploys a test USDC asset contract, the `pact` contract (the released build, checked against its
   published hash) and `ReceiptAnchor` (the vendored Accensa build, checked against its pinned hash).
4. Migrates the database and writes `dev/stack/.state/studio.env`.
5. If a Pactwright-Kit checkout is next to this repo (`../pactwright-kit`, or `STACK_KIT_DIR`), builds
   the verifier image and starts it on port 8787. Its key is the one the `pact` contract was deployed
   with, so a verdict it signs is accepted on this chain.

The chain keeps nothing between runs. Every `stack:up` starts it empty and deploys the contracts again,
so contract IDs change each time. The database volume survives until `stack:down`.

## What `stack:demo` shows

It mints test USDC to the buyer and opens a 1 USDC escrow pact with a verdict deadline about twelve
ledgers away and silence set to refund. Local ledgers close about once a second, so within a minute the
pact page's release clock says the money can be returned, and `/release` lists it. To send the release
yourself, copy the command the page prints and fill in a key:

```bash
stellar --config-dir dev/stack/.state/stellar contract invoke --id <pact contract> \
  --rpc-url http://127.0.0.1:8000/rpc --network-passphrase "Standalone Network ; February 2017" \
  --source seller -- release --pact_id <pact id>
pnpm stack:sync
```

Any funded key works; the money goes to the buyer whoever sends it.

## What it does not do

- **Judge a delivery.** The verifier starts with a placeholder model key, which is enough for `/health`
  and for serving stored envelopes. To get verdicts, set `VERIFIER_PROVIDER`, `VERIFIER_MODEL` and
  `VERIFIER_LLM_API_KEY` before `stack:up`.
- **Run a facilitator.** There is no x402 facilitator in the stack, so there is no sponsored release
  (the pact page prints the CLI command instead) and no exact-refund purchases.
- **Schedule syncs.** Nothing calls `/api/sync` for you: run `pnpm stack:sync`, or let `stack:demo` do it.
- **Give exact times.** Studio assumes about 5 seconds a ledger when it cannot measure the rate, and a
  local network closes one a second, so "about 4 minutes" on a pact page is nearer one. Ledger numbers
  are always exact.
- **Link to an explorer.** Transaction and account links go to stellar.expert, which cannot see a local
  network.

## Settings

| Variable | Default | What it changes |
|---|---|---|
| `STACK_POSTGRES_PORT` | 55432 | Postgres port on your machine |
| `STACK_STELLAR_PORT` | 8000 | Stellar RPC and friendbot port |
| `STACK_VERIFIER_PORT` | 8787 | Verifier port |
| `STACK_STUDIO_PORT` | 3000 | Port `stack:dev`, `stack:demo` and `stack:sync` use for Studio |
| `STACK_KIT_DIR` | `../pactwright-kit` | Where to build the verifier from |
| `STACK_SKIP_VERIFIER` | unset | Set to `1` to leave the verifier out |

The stellar CLI's keys and network for the stack live in `dev/stack/.state/stellar`, not in your own
keystore. `dev/stack/.state` is ignored by git and deleted by `stack:down`.

## When something fails

- `Port … is already in use by something else`: another program holds it. Move the stack with the
  variable the message names.
- `… did not come up within N s`: `docker ps` shows whether the container is running, and
  `docker logs pactwright-stack-stellar-1` (or `-postgres-1`) shows why not.
- `… has the wrong hash`: a downloaded contract is not the build this repo pins. The script refuses to
  deploy it; check your connection and any proxy, then run it again.
- `Verifier FAILED to start`: the rest of the stack still works. The build output is in
  `dev/stack/.state/verifier-build.log`.
