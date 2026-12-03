# ADR-024: A scheduled keeper keeps the contract alive and releases escrow that is due

- **Status:** Proposed (2026-12-03)
- **Governs:** `apps/web/lib/keeper.ts`, `app/api/keeper/route.ts`, the `keeper` job in `studio-cron.yml`
- **Related:** ADR-021 (release clock: release is offered, never automatic), ADR-023 (the playground: the
  only other pact call Studio signs). Numbers are global across the three repos; 024 was the next free one.

## Context

Two things were left for whoever happened to come along:

1. **The contract's lifetime.** A Soroban contract's instance and code are archived when their TTL runs
   out. `pact` extends its instance when it is used, by 30 days, but nothing extends it in a quiet
   month. On testnet on 2026-11-30 the instance and code had been archived, and the next call paid about
   11.8 XLM to restore them. The cost lands on a buyer or seller who did nothing to cause it.
2. **Escrow that is due.** After a pact's deadlines pass, its money waits until someone calls `release`.
   Testnet pact `a81d85e8…` waited 32 days. ADR-021 made that visible and gave people a button; nothing
   presses it.

## Decision

An hourly pass (`GET /api/keeper`, behind `CRON_SECRET`, run by `studio-cron` after anchoring):

1. **TTL.** Reads the `pact` contract's instance and code entries. When either has less than two weeks
   left, extends both to about 60 days (`ExtendFootprintTTL`); if either is already archived, restores
   them first (`RestoreFootprint`). `KEEPER_TTL_THRESHOLD_LEDGERS` overrides the threshold.
2. **Release.** For up to ten escrow pacts the index shows as due, simulates `release`, and sends only
   those the chain confirms. It goes through the sponsoring facilitator when one is configured, and with
   the keeper's own key otherwise or when the sponsor refuses. The rest wait for the next pass.
3. **The key.** `KEEPER_SECRET`, falling back to the anchorer's key, which already pays Studio's fees on
   test networks. Refused on pubnet, exactly as the anchorer key is, until a KMS signer exists.

## Why this is safe

- Extending TTL moves no money and changes no state the contract reads.
- `release` needs no signature and pays only the buyer; the keeper's key pays the fee and receives nothing.
  This is the same transaction ADR-021 lets any visitor send.
- Nothing is sent without a successful simulation, so a stale index cannot make the keeper send a release
  the contract would refuse.

## Consequences

- Run on a local network (ADR-022): the instance and code went from ~30 to ~60 days of TTL, a pact past
  its deadlines was released with the full amount to the buyer, and a second pass did nothing. Not yet run
  against an archived contract; that path is unit-tested.
- The keeper's account needs XLM for fees. The `sponsor_balance` probe watches the anchorer's account,
  which is the keeper's unless `KEEPER_SECRET` is set separately.
- ADR-021's "release is never automatic" no longer holds for pacts past their deadlines. The button stays,
  for a visitor who does not want to wait for the next pass.
