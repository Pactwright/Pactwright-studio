# Changelog — pactwright-studio

All notable changes to this project are documented here. Versioning follows SemVer;
pre-1.0 minor versions may contain breaking changes.

## [Unreleased]
- Follows contracts ADR-028 and ADR-029: the playground's demo `open` names the contract's configured verifier (`OpenParams.verifier`), and the indexer records `refund_claimed` on the pact timeline without changing state or amounts (migration `011_refund_claimed_stage.sql`).
- Exact-refund pact ids are recomputed with the contract binding from ADR-027 (audit H-02): `pactIdOf` takes the contract first, and Studio derives the USDC SAC from its trusted issuer and refuses records naming another token.
- ESLint (Next's core-web-vitals and TypeScript rules) runs in CI as `pnpm lint`; internal links use `next/link`, and the nav drawer and certificate checks no longer reset state inside effects (XC-19).
- `SECURITY.md` no longer names an email address that does not exist; report through the private advisory form.
- Seller doctor at `/doctor`: checks a seller's paid route the way a buyer's agent would and says what to fix, fetching only public https addresses (S-27).
- Keepers at `/api/keeper`, hourly in `studio-cron`: the `pact` contract's TTL is extended before it archives, and escrow that is due is released without anyone pressing the button (S-28, S-29, ADR-024).
- Public status page at `/status` from the recorded probe history, and buyer statements at `/statement/<address>` as CSV or JSON (S-25, S-26).
- Playground at `/try`: a visitor opens a real demo pact with Studio's demo account, on test networks only and off by default (S-24, ADR-023).
- Local stack: `pnpm stack:up` starts Postgres, a private Stellar network with the contracts deployed, and the verifier; `STELLAR_NETWORK=local` is accepted with its own passphrase and a local RPC (XC-17, ADR-022). The release simulation now reaches a plain-http RPC.
- Verdict viewer on the pact page: the verifier's signed envelope, the rules that fired, and its checks, re-runnable in the browser (S-23).
- Network stats at `/stats`, a public seller record at `/seller/<address>` with an embeddable SVG badge at `/badge/<address>`, and Atom feeds of state changes (S-20, S-21, S-22). New optional `STUDIO_PUBLIC_URL`.
- Deadline clock on the pact page, the `/release` board and `POST /api/pacts/{id}/release`: anyone can return escrow the contract says is due, checked on-chain first and paid for by the facilitator (S-19, ADR-021). New optional `FACILITATOR_API_KEY`.
- OpenSSF Scorecard workflow and badge; CODEOWNERS uses org teams; branch-protection and Dependabot policy documented (F-06, F-07).
- Project scaffold (structure, data models, stubs). See `ROADMAP.md`.
