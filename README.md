<p align="center">
  <img src="brand/pactwright-mark.png" alt="Pactwright" width="128">
</p>

<p align="center">
  <b>Where every pact becomes visible and provable.</b><br>
  Public pact timelines, verifiable receipts, and dashboards for sellers and agent owners.
</p>

<p align="center">
  <a href="https://github.com/Pactwright/Pactwright-studio/actions/workflows/ci.yml"><img src="https://github.com/Pactwright/Pactwright-studio/actions/workflows/ci.yml/badge.svg" alt="CI status"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="MIT license"></a>
  <a href="https://scorecard.dev/viewer/?uri=github.com/Pactwright/Pactwright-studio"><img src="https://api.scorecard.dev/projects/github.com/Pactwright/Pactwright-studio/badge" alt="OpenSSF Scorecard"></a>
</p>

<p align="center">
  <a href="https://pactwright-studio.vercel.app"><strong>Open Studio</strong></a> ·
  <a href="https://pactwright.github.io/docs/"><strong>Documentation</strong></a> ·
  <a href="#quick-start"><strong>Quick start</strong></a> ·
  <a href="#anchoring-and-dashboards"><strong>Anchoring</strong></a> ·
  <a href="https://github.com/Pactwright/Pactwright-studio/releases/download/v0.1.0-rc.1/brag.mp4"><strong>Watch Film (1080p)</strong></a>
</p>

<p align="center">
  <a href="https://github.com/Pactwright/Pactwright-studio/releases/download/v0.1.0-rc.1/brag.mp4">
    <img src="https://github.com/Pactwright/Pactwright-studio/releases/download/v0.1.0-rc.1/film-preview.webp" width="100%" alt="Pactwright Launch Film: one agent, four purchases, four endings, each enforced on Stellar testnet">
  </a>
</p>

> [Watch the full film (1080p, 60 fps, with music and sound)](https://github.com/Pactwright/Pactwright-studio/releases/download/v0.1.0-rc.1/brag.mp4)  
> *One agent, four purchases, four different endings on Stellar testnet: paid pro rata for 3 of 4 pages, refunded for a tortilla recipe, refunded when nobody answered, and half refunded after a dispute.*

> [!IMPORTANT]
> **Live on testnet: [pactwright-studio.vercel.app](https://pactwright-studio.vercel.app).** It indexes the
> `pact` contract, and anchors receipts on the deployed `ReceiptAnchor`. Syncs land hours apart, not every
> 5 minutes ([Deploy](#deploy)); every proof verifies on-chain with `verify_receipt`. Testnet only, not
> audited. The seller and buyer dashboards read the same indexed pacts; there is no
> sign-in yet. [What works today](#what-works-today) has the details.

## Overview

An escrow contract settles the money, but people still need to see what happened and prove it later. Studio follows the contract on-chain, renders one page per purchase, and turns each final outcome into a receipt that anyone can check without trusting Studio, GitHub or whoever hosts the page.

| Question | Without Studio | With Studio |
|---|---|---|
| "What happened to my purchase?" | Read raw contract events in an explorer | A timeline page per pact: opened, verdict, settled or released, with links to every transaction |
| "Can I prove I paid for this?" | Trust the seller's server | A certificate: a receipt plus a Merkle proof against a root anchored on Stellar |
| "Is the certificate real?" | Ask whoever issued it | Check the proof yourself, offline, or against `ReceiptAnchor.verify_receipt` on-chain |
| "How is my business doing?" | Spreadsheet the events | Merchant dashboard: revenue, refund and dispute rates, cost per route |
| "What are my agents spending?" | Track every wallet by hand | Principal view: budgets and live pacts per agent |

The interface keeps three objects that carry meaning: the Pactwright seal, which presses in when a certificate verifies; stamps for a pact's state (teal when the money moved as agreed, rose when it came back, indigo while it is in escrow); and the timeline as a chain of blocks, each labelled with its ledger. Amounts and events are in plain words ("1.00 USDC to the seller, 0.00 USDC back to the buyer"). It works without JavaScript for lookup, respects reduced motion, and has been audited at phone, tablet and desktop sizes, including at 200% text.

### Architecture

Five parts. None of them can move a pact's money; only the contract does.

1. The indexer reads `pact` and `RefundVault` events from Stellar RPC on a schedule, keeps one cursor per source, and writes idempotently, so a re-run never double-counts. If the cursor falls behind RPC retention it backfills from an archival RPC or an HTTP history source, and raises an alert at 50% of the retention window.
2. Receipt leaves: when a pact reaches a final state (settled, released or refunded), its outcome is hashed into a leaf covering who paid whom, how much, and in which transaction. The leaf is byte for byte the contract's `receipt_leaf`, tested against its vectors, and every receipt keeps its leaf inputs so anyone can recompute it.
3. The anchorer collects pending leaves into a sorted-pair SHA-256 Merkle tree in Accensa's `ReceiptAnchor` format, bounded by a maximum batch size and a minimum interval. Each batch is recorded as a plan before it is sent; the next run reconciles plans against the chain first, so a batch is never anchored twice or lost.
4. The certificate is the receipt plus the sibling hashes from leaf to root. Recompute the root offline and compare it with the anchored one. The proof needs nothing from Studio.
5. The web app is a Next.js app over the same Postgres: public timeline, certificate viewer, merchant and principal dashboards, and an ops health route.

| Path | What |
|---|---|
| [`apps/web/app`](apps/web/app) | Next.js pages and API routes |
| [`apps/web/lib/indexer`](apps/web/lib/indexer) | Event sources, decoding, cursor, backfill |
| [`apps/web/lib/anchorer`](apps/web/lib/anchorer) | Reconcile, batch, anchor, proofs (core-team path) |
| [`apps/web/lib/verify.ts`](apps/web/lib/verify.ts) | Receipt leaves and offline proof verification |
| [`apps/web/lib/ops`](apps/web/lib/ops) | Monitoring signals |
| [`apps/web/components`](apps/web/components) | Timeline, certificate card, transaction links |
| [`apps/web/test`](apps/web/test) | Unit tests and Playwright specs |
| [`migrations`](migrations) | Schema, migration runner and seed data |
| [`templates/pollar-studio`](templates/pollar-studio) | Storefront template for Pollar Studio sellers |
| [`docs`](docs) | PRD, architecture, essentials, project structure |

## Anchoring and dashboards

How a receipt becomes provable, the trust model, and the anchoring and dashboard details are in [docs/OVERVIEW.md](docs/OVERVIEW.md).

### What works today

| Piece | Status | Notes |
|---|---|---|
| Postgres schema and migrations | Working | `001_core.sql` through `012_alert_delivery.sql`. Each file is applied once; the runner records what it applied |
| Indexer: Stellar RPC `getEvents` | Testnet | `pact` events and RefundVault refunds, one cursor per source, one database transaction per event, idempotent |
| Out-of-order events | Working | A refund whose pact isn't indexed yet can't be written (`pact_events.pact_id` references `pacts`), so it is held in `deferred_events` and retried at the end of every pass. It is never dropped and never stalls the source's cursor |
| Receipt leaves | Working | Byte for byte as the contract's `receipt_leaf`, tested against its vectors. Each receipt keeps its leaf inputs so anyone can recompute it |
| Anchorer: `anchor_batch` | Testnet | Real transactions signed by the ReceiptAnchor admin key. Batch 1: 9 receipts, [`be51068e…`](https://stellar.expert/explorer/testnet/tx/be51068eea65b8f47799253ca45bd5e5d9c014d7cae0b873f19150658d8edfb0) |
| Crash safety | Working | Each batch is recorded as a plan before it's sent; the next run settles plans against the chain, so a batch is never anchored twice or lost |
| Certificates | Testnet | Every anchored proof verifies offline and with ReceiptAnchor's own `verify_receipt` |
| Lag alerting | Working | Alert past 11394 ledgers (~15.8 h), which is twice the worst gap the scheduler delivers, capped at 50% of RPC retention. Field by field in [Ops health](#ops-health) |
| Backfill from a history source | Working | If the cursor falls outside RPC retention, `sync` backfills from an archival RPC (`HISTORY_RPC_URL`) or an HTTP history source; without one it stops with an error rather than skip events |
| M0 (exact-refund) pacts | Working | They aren't opened on-chain, so Studio reads them from the facilitator's record after every sync, and stores one only after recomputing its pact ID and reading the transfer from Horizon ([ADR-026](docs/adr/ADR-026-exact-refund-pacts.md)). The live site has none to show yet. A refund that arrives before its pact is held in `deferred_events` and retried each pass |
| Home page, pact timeline, certificate viewer | Testnet | Live; Playwright end-to-end tests. Checked at phone, tablet and desktop sizes |
| Deadline clock and release board | Testnet | Each pact page shows both deadlines in plain time and who can move the money now. Once the contract allows it, the page also gives anyone a way to return the escrow to the buyer. [`/release`](apps/web/app/release/page.tsx) lists every escrow pact that is due. Studio simulates `release` on-chain before offering or sending anything, and the sponsoring facilitator pays; without `FACILITATOR_API_KEY` the page gives the CLI command instead. First sponsored release on testnet: pact `a81d85e8…2027`, 1 USDC back to its buyer, tx [`76acf1d0…0694`](https://stellar.expert/explorer/testnet/tx/76acf1d0ea27fe209fb0816a77e7c701cc649a75a7a5b3c232a421f476e00694) ([ADR-021](docs/adr/ADR-021-release-clock.md)) |
| Network stats | Working | [`/stats`](apps/web/app/stats/page.tsx): pacts by mode and state, money paid to sellers against money returned to buyers, and the median ledgers from opening to a verdict and to closing. Counted from the index on each request |
| Seller record and badge | Working | [`/seller/<address>`](apps/web/app/seller/%5Baddress%5D/page.tsx): a seller's closed pacts, full refunds, verdicts and time to close. Percentages appear only from 10 closed pacts; below that the page shows counts. `/badge/<address>` is the same record as an embeddable SVG |
| Verdict viewer | Working | On a pact page, once a verdict is recorded: the on-chain decision, then the verifier's signed envelope fetched by the hash the contract stored, with the rules that fired, the evidence hashes, and five checks (proof hash, signature, same pact, same condition, same decision). A button re-runs the hash and signature checks in the visitor's browser with Web Crypto. Needs `VERIFIER_URL`; without it the page shows the on-chain verdict and says why there is no envelope |
| Playground | Built, off by default | [`/try`](apps/web/app/try/page.tsx): a visitor opens a real 0.10 USDC pact with Studio's demo account as the buyer, then watches its deadlines and release. Needs `DEMO_BUYER_SECRET` and `DEMO_SELLER_ADDRESS`; refuses on pubnet. The home page links to it only when it is set up. Run on a local network and on testnet ([ADR-023](docs/adr/ADR-023-playground-demo-buyer.md)) |
| Seller doctor | Working | [`/doctor`](apps/web/app/doctor/page.tsx): a seller gives the address of its paid route, and Studio makes one unpaid request the way a buyer's agent would, then reports each problem with its fix: the status, the x402 v2 terms, the pact terms (mode, seller account, price, network, token, condition, delivery key, refund vault or contract), and whether the named verifier answers with the key in the terms. It fetches https only, refuses private and local addresses including names that resolve to them, and pins the connection to the address it checked |
| Keepers | Testnet | `GET /api/keeper` (hourly in `studio-cron`, behind `CRON_SECRET`) extends the `pact` contract's instance and code TTL when less than two weeks is left, restoring them first if archived, and releases up to ten escrow pacts a pass that the chain confirms are due. Through the sponsor when there is one, otherwise with `KEEPER_SECRET` or the anchorer's key; refused on pubnet ([ADR-024](docs/adr/ADR-024-keepers.md)) |
| Status page | Working | [`/status`](apps/web/app/status/page.tsx): each health check's last result and its last 14 days, from the probe history `/api/ops/health` records. A day with no checks is shown as a gap, and a record older than 16 hours is called out of date |
| Buyer statements | Working | `/statement/<address>` exports a buyer's or principal's pacts as CSV, or JSON with `?format=json`: amounts, state, and a link to each receipt's certificate. A principal's statement covers its agents |
| Feeds | Working | Atom feeds of state changes: `/feed.xml`, `/seller/<address>/feed.xml` and `/pact/<id>/feed.xml`. Entry times are when Studio recorded the change, since events carry a ledger and no clock |
| Merchant dashboard, principal view | Working | Built from indexed pacts: a seller or buyer appears after its first pact, and registering only adds a name. With no account asked for, each opens on one where a seller has been paid. Escrow pacts show no resource address, because the contract does not record one. Agent budgets appear only where one is recorded, and nothing in Studio creates one yet. No sign-in yet |
| Ops health probes | Working | All five probes are measured from their own source: sponsor balance, indexer lag, RPC retention and the anchoring backlog, the verifier error rate, and the sampled post-anchor verification. What each field means, and what a 503 says, is in [Ops health](#ops-health) |
| Pollar Studio storefront template | Template | `templates/pollar-studio`, built with the public Pollar SDK only |
| Hosted deployment | Testnet | [pactwright-studio.vercel.app](https://pactwright-studio.vercel.app) on Vercel. The [`studio-cron`](.github/workflows/studio-cron.yml) workflow drives syncs and hourly anchoring; the syncs that arrive are measured at 8.3 a day, not every 5 minutes ([Deploy](#deploy)) |

## Quick start

### 1. Installation

Requires Node.js 24, pnpm 10 and a PostgreSQL database.

```bash
git clone https://github.com/Pactwright/Pactwright-studio.git && cd Pactwright-studio
pnpm install
cp .env.example .env          # set DATABASE_URL, e.g. postgres://localhost:5432/pactwright
pnpm db:migrate               # creates the schema
pnpm db:seed                  # loads fixture pacts, receipts and accounts (local only)
```

To run everything on your own machine instead (Postgres, a private Stellar network with the contracts
deployed, and the verifier), use the local stack: `pnpm stack:up`, then `pnpm stack:dev` and
`pnpm stack:demo`. It needs Docker and the Stellar CLI; [dev/stack/README.md](dev/stack/README.md) has the details.

### 2. Configuration

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | Managed Postgres connection string |
| `STELLAR_NETWORK`, `STELLAR_NETWORK_PASSPHRASE`, `STELLAR_RPC_URL` | Network: `testnet`, `pubnet` or `local`. Startup fails if these are incomplete or inconsistent. `local` needs its own passphrase and an RPC on this machine (ADR-022) |
| `HISTORY_RPC_URL` / `HISTORY_SOURCE_URL` | Backfill when the cursor falls outside RPC retention: an archival Stellar RPC, or an HTTP service returning base64-XDR events and `scannedThroughLedger` |
| `PACT_CONTRACT_ID`, `RECEIPT_ANCHOR_ID`, `FACILITATOR_URL` | What to index and where to anchor ([addresses](https://github.com/Pactwright/Pactwright-contracts/blob/main/DEPLOYMENTS.md)) |
| `FACILITATOR_API_KEY` | Optional. With `FACILITATOR_URL`, lets Studio hand a checked `release` to the facilitator's `/pact/submit`, which pays the fee. Unset, the release button is replaced by the CLI command and nothing is sent |
| `INDEX_START_LEDGER`, `REFUND_VAULT_IDS` | First ledger to index; RefundVaults whose refunds are indexed |
| `ANCHORER_SECRET` | `ReceiptAnchor` admin key, testnet only (refused on pubnet) |
| `KEEPER_SECRET` | Optional, test networks only. The account that pays the keepers' fees; the anchorer's key is used when unset |
| `KEEPER_TTL_THRESHOLD_LEDGERS` | Optional. Extend the contract's TTL when less than this is left (default: two weeks of ledgers) |
| `ANCHORER_SECRET_REF` | KMS reference to the anchorer key for pubnet (not supported yet) |
| `ANCHOR_MAX_BATCH_SIZE` | Maximum receipts to anchor per batch (default: 100, hard cap: 1000) |
| `ANCHOR_MIN_INTERVAL_SECONDS` | Minimum elapsed seconds between anchored batches (default: 0) |
| `VERIFIER_URL` | The verifier whose verdict counters feed the `verifier_error_rate` probe (`/api/ops/health`) |
| `SPONSOR_ACCOUNT` | Address the low-balance probe watches, when the signing key is not in the environment (pubnet) |
| `CRON_SECRET` | Protects `/api/sync` and `/api/anchor` |
| `DEMO_BUYER_SECRET`, `DEMO_SELLER_ADDRESS` | Optional, test networks only. Turns on `/try`: the secret of a funded demo account with test USDC, and the account named as seller. The demo account must hold nothing else and must not be the anchorer |
| `STUDIO_PUBLIC_URL` | Optional. The public origin used for absolute links in feeds and the badge embed snippet; defaults to the request's own origin |
| `OPS_ALERT_WEBHOOK` | Where the health check sends its alerts: a Slack or Discord webhook, or any address that takes JSON. Without it nobody is alerted ([Ops health](#ops-health)) |
| `PROBE_MIN_SPONSOR_BALANCE_XLM` | Minimum XLM balance threshold for sponsor account (default: 10) |
| `PROBE_MAX_INDEXER_LAG_SECONDS` | Optional wall-clock lag threshold in seconds; when set it is checked in addition to the ledger threshold. Unset by default |
| `PROBE_MAX_INDEXER_LAG_LEDGERS` | Optional override for indexer lag ledger threshold |
| `PROBE_MAX_PENDING_CERTIFICATES` | Max pending unanchored certificates threshold (default: the larger of 500 and 2 × `ANCHOR_MAX_BATCH_SIZE`) |
| `PROBE_MAX_VERIFIER_ERROR_RATE` | Max verifier error rate fraction threshold (default: 0.05) |

### 3. Usage

```bash
pnpm dev                      # http://localhost:3000
```

The routes the app serves, described for programs in [`docs/openapi.yaml`](docs/openapi.yaml):

| Route | Kind | Purpose |
|---|---|---|
| `/` | Page | Pact lookup and the latest pacts |
| `/pact/[id]` | Page | Public pact timeline (`/pact?id=…` redirects here, so lookup works without JavaScript) |
| `/verify` | Page | Certificate viewer: offline proof plus on-chain status |
| `/try` | Page | Playground: open a demo pact without a wallet |
| `/doctor` | Page | Seller doctor: check a seller endpoint the way a buyer's agent would |
| `/status` | Page | Health checks: last result and the last 14 days |
| `/statement/[address]` | File | A buyer's or principal's pacts as CSV, or JSON with `?format=json` |
| `/stats` | Page | Outcomes, money flow and verdict timing across the index |
| `/seller/[address]` | Page | One seller's public record, with its badge |
| `/badge/[address]` | Image | The seller badge as SVG; failures are images too, and are never cached |
| `/feed.xml`, `/seller/[address]/feed.xml`, `/pact/[id]/feed.xml` | Feed | Atom feeds of state changes |
| `/merchant` | Page | Seller dashboard |
| `/principal` | Page | Agent owner view |
| `GET /api/pacts/:id` | API | A pact and its events |
| `GET /api/certificates/:id` | API | A certificate: `pending` until anchored, then `anchored` with its proof |
| `GET /api/sync` | Cron | One indexer cycle (requires `CRON_SECRET`) |
| `GET /api/keeper` | Cron | One keeper pass: extend the contract's TTL, release what is due (requires `CRON_SECRET`) |
| `GET /api/anchor` | Cron | One anchoring cycle (requires `CRON_SECRET`) |
| `GET /api/ops/health` | Ops | Health and monitoring signals, field by field in [Ops health](#ops-health) |
| `GET /api/ops/liveness` | Ops | Liveness probe for deployment health checks |

The data behind those pages:

| Table | Holds |
|---|---|
| `pacts` | One row per pact: parties, cap, state, amounts, deadlines |
| `pact_events` | Every on-chain event, keyed so a re-index is idempotent |
| `verdicts` | Verifier envelopes and attestations per pact and milestone |
| `receipts` | One leaf per final outcome, with its batch and proof once anchored |
| `receipt_batches` | Each anchored Merkle root and its transaction |
| `sync_state` | The indexer's cursor per source |
| `sellers`, `routes`, `agents`, `budgets` | Accounts for the dashboards (v1) |

Tests:

```bash
pnpm typecheck
pnpm test                     # 62 unit tests
pnpm --filter web e2e         # 3 Playwright end-to-end tests
```

### Exact-refund pacts

Exact-refund pacts are plain USDC transfers, so Studio learns about them from the facilitator's record
(`GET /pactwright/exact-pacts`) and shows one only after recomputing its pact id and reading the transfer
from Horizon ([ADR-026](docs/adr/ADR-026-exact-refund-pacts.md)). Needs `FACILITATOR_URL`; `HORIZON_URL`
and `USDC_ISSUER` default to the network's own.

### Webhooks

Get a signed POST every time a pact an address buys or sells changes state (opened, paid, verdict,
settled, meter closed, released, refunded). The events are public, so any address can be followed.

```bash
curl -X POST https://pactwright-studio.vercel.app/api/webhooks \
  -H 'content-type: application/json' \
  -d '{"address":"G…","url":"https://your.app/pactwright"}'
# → { "id": "wh_…", "secret": "whsec_…", "manageToken": "whtok_…" }   (shown once: keep both)
```

Each delivery's body names the event (`type`, e.g. `pact.settled`), your `role` (buyer or seller), the pact
and its amounts, and a link to its Studio page. Check the signature before trusting it:

```ts
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret: string, header: string, body: string): boolean {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false; // older than five minutes: a replay
  const expected = createHmac("sha256", secret).update(`${t}.${body}`).digest();
  return timingSafeEqual(expected, Buffer.from(v1, "hex"));
}
// verify(secret, req.headers["pactwright-signature"], rawBody)
```

Answer any 2xx to acknowledge. Anything else, or no answer, is retried after 1, 5, 30, 120 and 720 minutes,
then marked failed. Redirects are not followed, and only https URLs on public addresses are called.
`GET /api/webhooks/{id}` with `Authorization: Bearer <manageToken>` shows the subscription and its last 50
deliveries; `DELETE` stops it. Use the `Pactwright-Event-Id` header to ignore a delivery you already handled.

### Deploy

Testnet is live at [pactwright-studio.vercel.app](https://pactwright-studio.vercel.app), hosted on Vercel (project `pactwright-studio`, root directory `apps/web`). [`apps/web/vercel.json`](apps/web/vercel.json) runs the migrations before every build. Vercel's Hobby plan only runs crons daily, so the [`studio-cron`](.github/workflows/studio-cron.yml) GitHub Actions workflow asks for `/api/sync` every 5 minutes and `/api/anchor` every hour. It needs the repository secrets `STUDIO_URL` and `CRON_SECRET` (the same value as on Vercel), and fails loudly without them.

The schedule arrives far less often than the workflow asks. Measured on 2026-11-05 over the 56 `schedule` runs of the previous 6.74 days: 8.3 runs a day against the 312 a day those two cron entries imply (2.66%), with gaps of median 3.02 h, p90 5.67 h and worst 7.91 h. 51 of the 56 were created off a scheduled minute yet started within a second of being created, so the ticks reach Actions late; they are not queueing behind a busy runner. None was cancelled, none failed, and each took 18 s at the median and 79 s at worst.

The workflow's configuration is not the cause. The other scheduled workflow in this repo, `synthetic-keepalive.yml`, asks for `*/10 * * * *`, uses a different lock with `cancel-in-progress: true`, and arrives at 4.1 runs a day, so the shortfall is in the account's schedule delivery. Sync and anchor hold separate concurrency locks, so a slow anchor cannot sit on the lock a sync tick needs. The indexer-lag alert in [`apps/web/lib/ops/monitoring.ts`](apps/web/lib/ops/monitoring.ts) is derived from the gap that is delivered, not from the 5 minutes the file asks for.

1. `vercel link` from the repository root, choosing `apps/web` as the root directory, then `vercel deploy --prod`.
2. Set the Production environment variables (`vercel env add <NAME> production`): `DATABASE_URL`, `ANCHORER_SECRET` (the `ReceiptAnchor` admin key, testnet only), `RECEIPT_ANCHOR_ID`, `PACT_CONTRACT_ID`, `INDEX_START_LEDGER`, `REFUND_VAULT_IDS`, `STELLAR_NETWORK`, `NEXT_PUBLIC_STELLAR_NETWORK`, `STELLAR_NETWORK_PASSPHRASE`, `STELLAR_RPC_URL`, `VERIFIER_URL`, `FACILITATOR_URL`, `OPS_ALERT_WEBHOOK`, and `CRON_SECRET` (also set as a repository secret for the `studio-cron` workflow).
3. Check `/api/ops/health`: it reports every XC-03 signal, namely sponsor balance, indexer lag (must stay
   under 11394 ledgers, about 15.8 h: twice the worst measured sync gap, capped at 50% of RPC retention),
   pending certificates and the verifier error rate. A signal it cannot measure is listed as an alert,
   never as a pass, so an unreadable verifier or a missing `VERIFIER_URL` shows up as a 503, not an all-clear.

Scheduling lives in one place, GitHub Actions. `.github/workflows/studio-cron.yml` calls `/api/sync` and `/api/anchor` with the `CRON_SECRET` bearer token; either job can also be started by hand. `.github/workflows/studio-health.yml` opens `/api/ops/health` and asks for one run an hour. It needs only `STUDIO_URL`, and the run fails when something is unhealthy or Studio doesn't answer. `apps/web/vercel.json` deliberately has no `crons`, so there is no second, silently-dead set of schedules next to the real ones.

```bash
DATABASE_URL="<hosted-postgres-url>" pnpm db:migrate
```

A database that was indexed before migration 011 may have skipped verdicts: two pacts with the same condition
and the same files share an envelope hash, and only the first was stored. This lists them, and the receipts
that were built without their hash:

```bash
DATABASE_URL="<hosted-postgres-url>" pnpm db:repair-verdicts
```

It changes nothing until you add `--apply`. Then it stores the verdicts and rebuilds the receipts that are
still pending. Receipts that are already anchored are only listed.

### Ops health

`GET /api/ops/health` answers `200` when every probe cleared its threshold and `503` when any did not, so a monitor can act on the status code alone. The body has four fields:

| Field | Contents |
|---|---|
| `healthy` | `true` only when `alerts` is empty. |
| `probes` | One entry per signal in the table below, plus one entry for each signal whose source could not be read. |
| `alerts` | The `alert` text of every failing probe, in probe order. |
| `metrics` | The raw readings the thresholds were applied to, keyed by signal. |

Each probe in `probes` carries:

| Probe field | Meaning |
|---|---|
| `name` | Which signal this is: one of the five names in the table below. |
| `ok` | Whether the reading cleared its threshold. |
| `value` | The reading, in the unit below. Absent when the signal could not be read: a probe reports no number it did not measure. |
| `threshold` | The number `value` was compared against, after any override. |
| `configSource` | Where that threshold came from: `default:…`, `env:<VAR>`, `derived:…`, `explicit:argument`, `on-chain:…`, or `unmeasured`. |
| `alert` | The message the probe contributes to `alerts` when it fails; absent when it passes. |
| `unhealthySince` | On a failing probe: when this run of failures began, from the probe history. |
| `alertCount` | On a failing probe: how many checks in a row have failed, this one included. |

The five signals, each with the unit its `value` is in, the threshold it uses when nothing overrides it, and the variable that overrides it:

| Probe | `value` is | Default threshold | Fails when | Override |
|---|---|---|---|---|
| `sponsor_balance` | XLM the account that pays ledger fees holds | 10 | below it | `PROBE_MIN_SPONSOR_BALANCE_XLM` |
| `indexer_lag` | ledgers between the RPC's latest ledger and the slowest source's cursor | the smaller of 11394 (~15.8 h at the measured 5 s/ledger: twice the worst sync gap `studio-cron` actually delivers) and 50% of RPC retention, so 8640 (~12 h) on the ~24 h window the backfill default assumes | at or above it | `PROBE_MAX_INDEXER_LAG_LEDGERS` (ledgers); `PROBE_MAX_INDEXER_LAG_SECONDS` adds a separate wall-clock ceiling and is checked only when set |
| `pending_certificates` | receipts with no `batch_id` yet | the larger of 500 and 2 × `ANCHOR_MAX_BATCH_SIZE` (default batch 100, so 500) | above it | `PROBE_MAX_PENDING_CERTIFICATES` |
| `verifier_error_rate` | fraction of the verifier's verdict requests that errored since it started (0 to 1) | 0.05 | above it; a verifier that has served zero requests passes at 0 rather than dividing by zero | `PROBE_MAX_VERIFIER_ERROR_RATE` |
| `anchor_verification` | 1 when the last sampled post-anchor check passed, 0 when one failed | 1 (the on-chain `ReceiptAnchor.verify_receipt` verdict) | a failure is on record | none; the threshold is the chain's answer |

`metrics` reports the raw readings those thresholds were applied to: `sponsorBalanceXlm`, `indexerLagLedgers`, `rpcRetentionLedgers`, `indexerLagSeconds`, `pendingCertificatesCount`, `verifierTotalRequests`, `verifierErrorRequests`. A signal whose source could not be read contributes no key at all, so `metrics` can be shorter than the probe list.

The 503 rule: a probe that cannot be measured is an alert, never a pass. Every signal comes from its own source: the RPC's `getHealth` for lag and retention, `count(*) FROM receipts WHERE batch_id IS NULL` for the backlog, the sponsor account's own ledger entry for its balance, `GET <VERIFIER_URL>/health` for the verifier's counters, and the anchorer's post-anchor `ReceiptAnchor.verify_receipt` call for the sampled check. When one of those is unreachable, `evaluateSystemHealth` does not drop the signal and answer 200 with what it did get; it adds a probe with `ok: false`, `configSource: "unmeasured"`, no `value`, and an alert that names the reason it failed (`CRITICAL: verifier_error_rate could not be measured (VERIFIER_URL is not set); its threshold was not checked.`), which makes the whole report unhealthy and the response 503. A deployment where nothing at all could be measured answers 503 with `probes: []` and one CRITICAL alert rather than an empty all-clear. `anchor_verification` is the exception: it is only listed when a post-anchor failure has actually been recorded, so a healthy deployment reports four probes, not five.

The check itself sends the alerts, so one goes out only when something opens this address: `studio-health.yml`, a monitor or a person. When a signal begins to fail, the check sends one message to `OPS_ALERT_WEBHOOK`. If it doesn't arrive, the next check sends it again. Once it has arrived, that signal is quiet until it has recovered and fails again. The body is the whole report, plus the message as `text` for Slack and as `content` for Discord. While the database is unreachable nothing can be remembered, so every check sends the alert. Without `OPS_ALERT_WEBHOOK` the server log says at each check that nobody is alerted.

## Community

- Discord: [discord.com/invite/CpgrrhPeC](https://discord.com/invite/CpgrrhPeC)
- Telegram: [t.me/Pactwright](https://t.me/Pactwright)
- Documentation hub: [pactwright.github.io/docs](https://pactwright.github.io/docs/)
- The other repositories: [Contracts](https://github.com/Pactwright/Pactwright-contracts) · [Kit](https://github.com/Pactwright/Pactwright-Kit)
- Security reports go through [`SECURITY.md`](SECURITY.md), privately and never in a public issue.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [AGENTS.md](AGENTS.md). Every pull request updates [ROADMAP.md](ROADMAP.md): task status, progress counts and one Update log line. A pull request that does not touch it fails `roadmap-check`. `main` is protected, so pull requests need a review and green checks. The anchorer and the migrations are core-team paths (see `CODEOWNERS`).

### Contributors

<img src="https://contrib.rocks/image?repo=Pactwright/Pactwright-studio" alt="Contributors to Pactwright-studio">

## License

Pactwright-studio is released under the [MIT License](LICENSE).

```text
Copyright (c) 2026 Pactwright contributors
```
