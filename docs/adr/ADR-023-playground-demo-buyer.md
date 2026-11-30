# ADR-023: Studio may open demo pacts with a key it holds, on test networks only

- **Status:** Proposed (2026-11-30). Core review needed: this is the first time Studio signs a pact call.
- **Governs:** `apps/web/lib/demo.ts`, `app/try/` · ARCHITECTURE §6.6 · PRD G1
- **Related:** ADR-021, whose rule "Studio signs nothing" this narrows; ADR-022 (the local network this
  was tested on). Numbers are global across the three repos; 023 was the next free one.

## Context

Nothing lets a visitor see a pact happen. The home page has a simulator, which is a model, and the
ledger shows pacts other people opened. Opening one takes a funded account with a USDC trustline, the
Kit, and a seller, which is more than a curious reader will do.

ADR-021 ranked this idea ("a sponsored demo buyer opens a real pact from the browser") high on impact
and last on effort, naming three costs: key custody, faucet abuse, and verifier cost on a public page.
It also wrote the rule this ADR has to change: Studio never signs a pact call.

## Decision

Studio may sign exactly one call, `open`, with a dedicated demo buyer key, under all of these:

1. **Off by default.** Without both `DEMO_BUYER_SECRET` and `DEMO_SELLER_ADDRESS` the page says the
   playground isn't set up and does nothing.
2. **Never on mainnet.** `STELLAR_NETWORK=pubnet` refuses, whatever else is set.
3. **The request chooses nothing.** The server action reads no field from the form. Buyer, seller, cap
   (0.10 USDC), deadlines (120 and 240 ledgers) and silence policy (refund) are constants in
   `lib/demo.ts`.
4. **No verifier is involved.** A demo pact names a real seller account and gets no delivery and no
   verdict, so it costs no model call. This answers the verifier-cost objection by not incurring it.
5. **The money comes back.** With silence = refund, once the verdict deadline passes anyone can `release`
   the pact (ADR-021's board shows it), and the full amount returns to the demo buyer. The playground
   needs topping up only for fees.
6. **Limits.** Three opens per visitor per hour and sixty per day per server instance, in memory. The hard
   limit is the demo account's balance: the balance is read before signing, and an open the account
   cannot cover is refused without spending a fee.
7. **Nothing else.** The demo key signs no `settle`, no `release`, no transfer. `release` still goes
   through the facilitator or the visitor's own key, as ADR-021 decided.

## What this does not protect against

- A visitor can lock the whole demo balance for one verdict window (about ten minutes) by opening pacts
  from several addresses. The page then says the account has nothing free and why. Nothing is lost.
- The key is a secret in the deployment's environment. If it leaks, the loss is the demo account's
  balance of test USDC and XLM. It must hold nothing else, and must not be the anchorer key.
- The per-instance limits do not hold across serverless instances. The balance check does.

## Consequences

- ARCHITECTURE_ESSENTIALS §10 now reads: Studio signs no pact call except `open` from the playground's
  demo buyer, on test networks.
- After opening, the server action runs one indexer pass so the pact's page exists at once. If that pass
  fails, the pact still exists and the page says it will appear after the next sync.
- Tested on a local network (ADR-022): two pacts opened from a browser and indexed, a third refused for
  lack of funds. Then on testnet, from a local Studio: pact `455d0b99…cb5c`, transaction `e99e24ed…99dc`, ledger
  6,008,423. That open cost about 10.4 XLM in fees, because the contract's entries had been archived and the
  call restored them; the demo account needs XLM for that after any quiet month.
