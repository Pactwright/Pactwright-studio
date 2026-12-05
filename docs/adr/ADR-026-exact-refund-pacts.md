# ADR-026: Exact-refund pacts in Studio, from the facilitator's record and checked on-chain

- **Status:** Proposed (2026-12-03)
- **Governs:** Studio `lib/exact-pacts.ts`, `lib/pact-id.ts`, `app/api/exact-pacts` · Kit `packages/seller/src/paywall.ts` · accensa/x402-facilitator-stellar (`GET /pactwright/exact-pacts`) · PRD G1
- **Related:** ADR-004 (facilitator `pact` scheme), ADR-019 (terms from the chain). 025 is the seller challenge endpoint in the Kit; 026 is the next free number.

## Context

Studio indexes pacts from the `pact` contract's events, so it shows escrow (M2) pacts only. An exact-refund
(M0) pact is a plain USDC transfer to the seller: nothing on-chain names a pact id, a condition or a mode.
Half the product is invisible in Studio, and a buyer's statement leaves out every M0 purchase.

Three parties see an M0 payment, and each knows part of it:

- The **buyer** knows everything, but Studio cannot ask every buyer.
- The **seller** derives the pact id after the facilitator verifies the payment: it has the payer, its own
  address, the buyer's nonce (`X-Pactwright-Nonce`) and the condition.
- The **facilitator** settles the transfer and keeps a durable settlement record, but never sees the nonce,
  so it cannot derive the pact id. Deriving it there would also be a second implementation of the pact-id
  hash outside `hashing.ts`/`hashing.rs`, which the hard rules forbid.

## Decision

1. **The seller names the pact.** When the paywall settles an `exact` payment, it adds `pactId`, `nonce` and
   `conditionHash` to the `extra.pactwright` of the requirement it sends to `settle`. The exact scheme
   checks scheme, network, asset, amount and payee, never `extra`, so settlement is unchanged.
2. **The facilitator keeps it, and says nothing about it.** For a successful `exact` settlement whose
   requirement carries `extra.pactwright.pactId`, it stores one row: the pact id, the seller's `extra.pactwright`
   as given, payer, payee, asset, amount and transaction hash. `GET /pactwright/exact-pacts?after=<cursor>`
   pages through them in order. The facilitator does not validate the Pactwright fields: it is a record of
   what the seller said, next to what the facilitator itself settled.
3. **Studio believes nothing it cannot check.** For each row it:
   - recomputes the condition hash from the condition (RFC 8785, `canonicalize` in `lib/envelope.ts`) and the
     pact id from payer, payee, nonce and condition hash (`pactIdOf` in `lib/pact-id.ts`), both pinned to the
     contracts' `condition_hash.json` and `pact_id.json` vectors;
   - reads the transaction from Horizon and requires a successful USDC transfer of exactly that amount from
     the payer to the payee;
   - only then stores the pact (`mode = 'exact-refund'`, state `paid`) and a `paid` event. A row that fails a
     check is skipped and logged, never shown.
4. The pass is its own cron route (`GET /api/exact-pacts`, behind `CRON_SECRET`), called after each sync, with
   its own cursor. A source it cannot read stops the pass where it is; a record that fails a check is skipped.

**Amended by ADR-027 (2026-12-05):** the pact id also commits to a contract address, the USDC SAC for an
exact-refund pact. Studio derives that SAC from the USDC issuer and network it already trusts
(`usdcSacOf` in `lib/exact-pacts.ts`), refuses a record whose `asset` is anything else, and passes it as
`pactIdOf`'s first argument.

## Consequences

- M0 pacts appear in Studio, on seller and buyer pages, in statements, feeds and webhooks, from the first
  seller running the updated Kit.
- A seller cannot invent a pact: the id must match the payer it was paid by, and the payment must be on-chain.
  A seller can leave a pact out (by running an old Kit), and nothing makes it report one.
- Refunds of M0 pacts are seller transfers with no pact on-chain either. They are not shown yet; showing them
  needs the seller's refund hook to report the refund the same way (follow-up).
- The facilitator gains one table and one public read route. The data is already public on-chain, except the
  condition, which the seller chose to publish in its 402 anyway.
