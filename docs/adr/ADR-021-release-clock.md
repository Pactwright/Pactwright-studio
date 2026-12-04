# ADR-021: Studio shows each pact's deadlines and lets anyone free money the contract says is free

- **Status:** Accepted (2026-12-04, core review). Proposed 2026-11-30. First sponsored `release` on
  testnet: tx [`76acf1d0…0694`](https://stellar.expert/explorer/testnet/tx/76acf1d0ea27fe209fb0816a77e7c701cc649a75a7a5b3c232a421f476e00694).
- **Governs:** `apps/web/lib/release.ts`, `lib/release-chain.ts`, `lib/throttle.ts`,
  `app/api/pacts/[id]/release/route.ts`, `app/release/`, `components/ReleaseClock.tsx` ·
  ARCHITECTURE §4 (release rules), §6.6, §8.5 · PRD G3, G6
- **Related:** ADR-004 (facilitator `pact` scheme and `/pact/submit`), ADR-014 (verifier key
  snapshot). ADR numbers are global across the three repos; 021 was the next free one.

## Context

The contract's buyer guarantee is `release`: it needs no signature, and anyone may call it once a
pact is `Denied`, or `Funded` with `Silence::Refund` past `verdict_deadline`, or `Funded`/`Allowed`
past `settle_deadline`. Nothing in the product shows a person that this moment has come.

Measured on testnet on 2026-11-30 (ledger 6,006,072):

- Pact `a81d85e8…2027` (1 USDC, escrow, silence = refund) is still `Funded`. Its verdict deadline
  was ledger 5,454,104 and its settle deadline ledger 5,454,464, so for about 32 days anyone could
  have returned the money to the buyer. Simulating `release` succeeds. Nobody did it.
- Its Studio page says **"In escrow"** and prints the two deadlines as bare ledger numbers. Nothing
  on the page says they have passed, what happens next, or that the visitor can act.
- The simulation restores three archived entries (the pact entry, the `pact` contract instance and
  its WASM) and asks for a resource fee of 118,340,012 stroops (≈ 11.8 XLM). Whoever calls first
  after a quiet month pays that, and a sponsor may refuse it.

PRD G6 says each guarantee is stated honestly per mode. A guarantee nobody can see, and that costs an
unknown amount to use, is only half-stated.

## Options considered

Ten candidates, scored for impact (on users, on Wave contributors and reviewers, on the honesty of
the product) and effort (S ≤ 1 day, M ≤ 3 days, L > 3 days):

| # | Idea | Impact | Effort | Notes |
|---|---|---|---|---|
| 1 | **Release clock**: show each pact's deadlines in plain time, check on-chain, and offer a sponsored `release` when allowed | High | M | Makes the core guarantee visible; a real stuck pact exists today |
| 2 | Network stats page (pacts by outcome, money returned vs paid, median time to verdict) from indexed data | Med-High | S | Honest traction, but 61 testnet pacts, mostly demos |
| 3 | One-command local stack (Postgres + quickstart network + Studio + verifier) for contributors | High for Wave | M-L | Strong Drips signal; the Stellar quickstart image makes CI heavy |
| 4 | "Try a pact" playground: a sponsored demo buyer opens a real pact from the browser | High | L | Key custody, faucet abuse and verifier cost on a public page |
| 5 | Embeddable "Protected by Pactwright" seller badge with live numbers | Med | S | Little value with no live sellers yet |
| 6 | Verdict viewer: model, effort, rules fired, envelope hash and signature checked in the browser | Med-High | M | Waits on ADR-018 (envelope hash) landing |
| 7 | Per-pact and per-seller feeds (webhook / RSS) of state changes | Med | M | Indexing runs hours apart, so "notify" would be late |
| 8 | `pactwright envelope` offline check in the CLI (kit#158) | Low-Med | S | Already an issue for contributors |
| 9 | Seller reputation from real outcomes (refund rate, ALLOW rate, time to settle) replacing sample data | Med-High | M | Small samples mislead; needs a minimum-sample rule |
| 10 | `create-pactwright-seller` scaffolder plus npm publication | High | S-M | Blocked on the npm scope and token (K-17), outside this repo |

Ranked by impact over effort: **1**, 2, 10 (blocked), 3, 9, 6, 5, 8, 7, 4.

## The case against #1

Taken seriously, because each point changes the design:

1. **Studio is a read-only explorer.** Every route reads the database the indexer writes, except
   one certificate check. A route that sends transactions changes what Studio is, its attack
   surface and what an operator must watch. *Answer:* Studio holds no signing key for this. It builds
   and simulates the call, and the facilitator's existing `/pact/submit` (ADR-004) pays, signs as
   source and enforces its own API keys, rate limits and daily fee ceiling. If no sponsor is
   configured, the page explains how to call `release` yourself and sends nothing.
2. **The index is stale.** Sync runs hours apart (S-10), so a page that offers "release" from the
   database alone will offer it for pacts the chain has already closed, and hide it for pacts that
   became releasable since the last sync. *Answer:* the database only decides what is worth asking.
   The page and the route both simulate `release` against the chain before offering or sending it,
   and say plainly when the chain and the index disagree.
3. **Fee abuse.** A public button that spends a sponsor's XLM invites someone to press it in a
   loop. *Answer:* a call is only forwarded after a successful simulation, and a pact can be
   released once on-chain, so the most a caller can spend is the fee of releases that were owed
   anyway. A per-pact cooldown and a per-client window (per instance, documented as such) stop
   repeated simulation load. The restore fee is shown before anyone presses anything.
4. **Times from ledgers are guesses.** Converting ledgers to "about 3 days" assumes a close time.
   *Answer:* the page always shows the ledger number, says "about", and uses the time measured from
   the RPC's latest ledger, not a constant, when the RPC gives one.
5. **One stuck pact is a small prize.** *Answer:* the size today is not the point. On pubnet, money
   stuck behind an unreadable page is the failure the product exists to prevent, and the first
   pubnet pact should not be the first time this path is exercised. It also turned up the archived
   contract instance above, which an operator must now handle (extend the TTL or budget the restore).
6. **It competes with #3 for contributor attention.** *Answer:* true; #3 stays the next candidate,
   and this work comes with well-scoped follow-ups (Freighter signing, a TTL keeper) that suit Wave
   issues.

Points 1–4 are design requirements below, not reasons to drop the idea.

## Decision

1. `lib/release.ts` mirrors the contract's release rule exactly (strict `>` on both deadlines,
   metered pacts never release on silence) as a pure function, tested at every boundary.
2. The pact page gets a **deadline clock**: both deadlines as ledger, passed/upcoming and approximate
   time; who can move the money now and what happens if nobody does. It handles the RPC being down
   (ledgers only, no guess), exact-refund pacts (no escrow: refunds come from the seller's vault),
   closed pacts, and unknown deadlines.
3. When the rule says a pact is releasable, the page simulates `release` and shows one of: releasable
   (amount, recipient, why, restore cost, and a button or self-serve instructions); already closed on
   chain (index behind); not releasable on chain (index ahead or wrong); unknown to the contract; or
   chain unreachable (no button).
4. `POST /api/pacts/{id}/release` does the same checks and forwards the simulated call to
   `FACILITATOR_URL/pact/submit` with `FACILITATOR_API_KEY`. It answers 200 (submitted, with the
   transaction), 400, 404, 409 (not releasable, already closed, with the ledger it opens at), 429
   (with `Retry-After`), 502 (sponsor refused or unreadable) and 503 (no sponsor configured, or chain
   unreachable). The page's button posts to it through a server action, so it works without JavaScript.
5. `/release` lists every escrow pact the index holds open, split into "can be released now" and
   "opens next", with empty, unavailable-database and unavailable-RPC states.
6. Nothing here changes the contract, the facilitator or the money rules.

## Consequences

- Studio needs `FACILITATOR_URL` and a `FACILITATOR_API_KEY` to sponsor; without them the feature
  degrades to instructions, never to a broken button.
- The throttle is per serverless instance. The real limits are the on-chain "once per pact" and the
  facilitator's fee ceiling; this one only spares the RPC.
- Operators should extend the `pact` contract instance's TTL on testnet, or every first call after a
  quiet period pays the restore. Tracked as a follow-up.
