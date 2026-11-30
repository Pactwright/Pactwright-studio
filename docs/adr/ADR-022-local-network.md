# ADR-022: Studio accepts a `local` network for development

- **Status:** Proposed (2026-11-30)
- **Governs:** `apps/web/lib/chain.ts` (`networkPassphrase`), `dev/stack/` · ARCHITECTURE §14 (startup
  fails if network config is incomplete)
- **Related:** ADR-021 (the release clock, whose on-chain check this made testable end to end). Numbers
  are global across the three repos; 022 was the next free one.

## Context

A contributor could not run Studio against anything but testnet. `chainConfig` accepted `testnet` or
`pubnet` and insisted the passphrase be that network's, so a private network (`stellar/quickstart
--local`, passphrase `Standalone Network ; February 2017`) was refused at startup. Every change to the
indexer, the anchorer or the release clock was therefore tested against a shared network whose state
nobody controls, or against mocks.

The rule being relaxed exists for a reason: a wrong passphrase means signing for the wrong chain.

## Decision

1. `STELLAR_NETWORK` may be `local`.
2. `local` has no default passphrase: `STELLAR_NETWORK_PASSPHRASE` must be set.
3. That passphrase may not be testnet's or pubnet's.
4. The RPC host must be this machine or a service on the same Docker network (`localhost`, `127.0.0.1`,
   `::1`, `host.docker.internal`, `stellar`). Anything else is refused.
5. `testnet` and `pubnet` behave exactly as before.
6. `dev/stack/` starts such a network with the contracts deployed, in one command.

Rules 2 to 4 mean a deployment cannot be moved to `local` by one stray variable: it would also need a
made-up passphrase and an RPC on its own host.

## Consequences

- The release path was exercised on-chain for the first time without a sponsor: a pact opened on the
  local network, passed its deadlines, was released by a key that was neither buyer nor admin, and Studio
  indexed it as released.
- It found a defect: the release simulation never set `allowHttp`, so it could not reach any plain-http
  RPC. Fixed in the same change.
- Explorer links still point at stellar.expert, which cannot see a local network.
- Kit's `loadNetworkConfig` still accepts only `testnet` and `pubnet`. The verifier does not use it (it
  takes a passphrase and an RPC URL directly), which is why the verifier runs in the stack. The agent and
  seller packages cannot target a local network yet; that needs its own change in Kit.
