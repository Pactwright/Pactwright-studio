/**
 * The chain side of ADR-021: what ledger it is, what `release` would do right now, and handing a checked
 * call to the sponsor. Every answer is a value, not an exception, because each failure has something
 * different to tell the person looking at the page.
 *
 * Studio signs nothing here. `release` needs no authorization, so the call is built and simulated with no
 * source account, and the facilitator's `POST /pact/submit` (ADR-004) pays the fee and submits it under
 * its own API keys, rate limits and fee ceiling — the same path `@pactwright-kit/contracts-client`'s
 * `submitPactCall` uses.
 */
import { contract, rpc, xdr } from "@stellar/stellar-sdk";
import { chainConfig, server, type ChainConfig } from "@/lib/chain";
import { NOMINAL_LEDGER_SECONDS } from "@/lib/release";

/** How long one RPC or sponsor round trip may take before the page gives up and says so. */
export const CHAIN_TIMEOUT_MS = 6_000;
export const SPONSOR_TIMEOUT_MS = 45_000;

export interface LedgerReading {
  sequence: number;
  /** Measured over the last ~hour of ledgers when the RPC allows it, otherwise the nominal 5 s. */
  secondsPerLedger: number;
  measured: boolean;
}

export type LedgerResult = { ok: true; ledger: LedgerReading } | { ok: false; reason: string };

/**
 * Why Studio has no ledger, in words safe to print on a public page. The raw reason can name a host or an
 * environment variable, so it goes to the server log and never into HTML.
 */
export type LedgerGap = "not-connected" | "no-answer";

export function ledgerGapWords(gap: LedgerGap): string {
  return gap === "not-connected"
    ? "This Studio isn't connected to a Stellar RPC"
    : "The Stellar RPC didn't answer just now";
}

export type ReleaseCheck =
  /** Simulation succeeded: sending it would return `cap` to the buyer. */
  | { kind: "releasable"; resourceFeeStroops: string; restores: number; transaction: string }
  /** Contract error #10: the rule is not met on-chain (the index is ahead of, or disagrees with, the chain). */
  | { kind: "not-releasable" }
  /** Contract error #4: the pact is already Settled or Released on-chain (the index is behind). */
  | { kind: "closed-on-chain" }
  /** Contract error #3: the contract has no such pact. */
  | { kind: "unknown-pact" }
  /** Any other contract error, by number. */
  | { kind: "rejected"; code: number }
  /** Studio could not ask: RPC down, timed out, or the network is not configured. */
  | { kind: "unreachable"; reason: string };

export type SponsorResult =
  | { kind: "submitted"; txHash: string; feeStroops: number | null }
  /** No `FACILITATOR_URL` / `FACILITATOR_API_KEY`: Studio cannot pay for anyone. */
  | { kind: "no-sponsor" }
  /** The facilitator answered and said no: rate limit, fee ceiling, a failed transaction. */
  | { kind: "refused"; status: number; reason: string; retryAfterSeconds: number | null }
  /** The facilitator did not answer, or answered something that is not its JSON. */
  | { kind: "unreachable"; reason: string };

export interface SponsorConfig {
  url: string;
  apiKey: string;
  network: "stellar:testnet" | "stellar:pubnet";
}

/** The sponsor, or null when Studio has none — a state the page explains, not an error. */
export function sponsorConfig(env: NodeJS.ProcessEnv = process.env): SponsorConfig | null {
  const url = env.FACILITATOR_URL?.trim();
  const apiKey = env.FACILITATOR_API_KEY?.trim();
  if (!url || !apiKey) return null;
  return {
    url: url.replace(/\/+$/, ""),
    apiKey,
    network: env.STELLAR_NETWORK?.trim() === "pubnet" ? "stellar:pubnet" : "stellar:testnet",
  };
}

/** Reads the chain configuration without throwing, for callers that render instead of failing. */
export function tryChainConfig(env: NodeJS.ProcessEnv = process.env): { ok: true; config: ChainConfig } | { ok: false; reason: string } {
  try {
    return { ok: true, config: chainConfig(env) };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

export async function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

const LEDGER_CACHE_MS = 15_000;
const LEDGER_ATTEMPTS = 2;
let cachedLedger: { at: number; rpcUrl: string; reading: LedgerReading } | null = null;

/** Test seam: forget the cached ledger. */
export function resetLedgerCache(): void {
  cachedLedger = null;
}

/** Ledgers to look back when measuring close time: ~1 hour, long enough to smooth one slow ledger. */
const RATE_WINDOW = 720;

/**
 * The current ledger, cached for a few seconds so a page that renders several clocks asks once.
 * The close rate is measured from the RPC's own close times when it serves `getLedgers`; when it doesn't,
 * the nominal rate is used and the reading says so.
 */
export async function currentLedger(config: Pick<ChainConfig, "rpcUrl">, now = Date.now()): Promise<LedgerResult> {
  if (cachedLedger && cachedLedger.rpcUrl === config.rpcUrl && now - cachedLedger.at < LEDGER_CACHE_MS) {
    return { ok: true, ledger: cachedLedger.reading };
  }
  const s = server(config);
  // Two short attempts rather than one long one: on 2026-11-30 a first read from a fresh process stalled
  // past 6 s while the next answered in 0.7 s. A stalled connection is retried; a refusal is not waited on.
  let latest: Awaited<ReturnType<rpc.Server["getLatestLedger"]>> | undefined;
  let failure = "";
  for (let attempt = 0; attempt < LEDGER_ATTEMPTS && !latest; attempt++) {
    try {
      latest = await withTimeout(s.getLatestLedger(), CHAIN_TIMEOUT_MS / LEDGER_ATTEMPTS, "Stellar RPC");
    } catch (err) {
      failure = err instanceof Error ? err.message : String(err);
    }
  }
  if (!latest) return { ok: false, reason: failure };
  const reading: LedgerReading = { sequence: latest.sequence, secondsPerLedger: NOMINAL_LEDGER_SECONDS, measured: false };
  const measured = await measureLedgerRate(s, latest).catch(() => null);
  if (measured) Object.assign(reading, { secondsPerLedger: measured, measured: true });
  cachedLedger = { at: now, rpcUrl: config.rpcUrl, reading };
  return { ok: true, ledger: reading };
}

async function measureLedgerRate(
  s: rpc.Server,
  latest: { sequence: number; closeTime?: string | number },
): Promise<number | null> {
  const latestClose = Number(latest.closeTime);
  if (!Number.isFinite(latestClose) || latestClose <= 0) return null;
  const start = latest.sequence - RATE_WINDOW;
  const page = await withTimeout(
    s.getLedgers({ startLedger: start, pagination: { limit: 1 } }),
    CHAIN_TIMEOUT_MS,
    "Stellar RPC getLedgers",
  );
  const first = page.ledgers?.[0];
  const firstClose = Number(first?.ledgerCloseTime);
  if (!first || !Number.isFinite(firstClose) || first.sequence >= latest.sequence) return null;
  const rate = (latestClose - firstClose) / (latest.sequence - first.sequence);
  // A rate outside 1–30 s/ledger is a misread, not a network; keep the nominal one instead.
  return rate >= 1 && rate <= 30 ? rate : null;
}

const CONTRACT_ERROR = /Error\(Contract, #(\d+)\)/;

/** Maps a simulation error string to what it means for release. Exported for tests. */
export function classifySimulationError(message: string): ReleaseCheck {
  const code = CONTRACT_ERROR.exec(message)?.[1];
  if (code === undefined) return { kind: "unreachable", reason: `simulation failed: ${message.slice(0, 200)}` };
  switch (Number(code)) {
    case 3:
      return { kind: "unknown-pact" };
    case 4:
      return { kind: "closed-on-chain" };
    case 10:
      return { kind: "not-releasable" };
    default:
      return { kind: "rejected", code: Number(code) };
  }
}

/** The narrow piece of `AssembledTransaction.build` this module uses, so tests can stand in for it. */
export type BuildRelease = (input: {
  contractId: string;
  pactId: string;
  networkPassphrase: string;
  rpcUrl: string;
}) => Promise<{
  simulation?: unknown;
  built?: { toXDR(): string };
}>;

const buildRelease: BuildRelease = ({ contractId, pactId, networkPassphrase, rpcUrl }) =>
  contract.AssembledTransaction.build({
    contractId,
    method: "release",
    args: [xdr.ScVal.scvBytes(Buffer.from(pactId, "hex"))],
    networkPassphrase,
    rpcUrl,
    // A local development network is plain http; the SDK refuses that unless told (ADR-022).
    allowHttp: rpcUrl.startsWith("http://"),
    parseResultXdr: (r: xdr.ScVal) => r,
  });

/**
 * Simulates `release(pact_id)` against the chain. The result decides whether the page offers the button
 * and whether the route forwards anything: a call that fails simulation is never sent.
 */
export async function checkRelease(config: ChainConfig, pactId: string, build: BuildRelease = buildRelease): Promise<ReleaseCheck> {
  let tx: Awaited<ReturnType<BuildRelease>>;
  try {
    tx = await withTimeout(
      build({ contractId: config.pactContractId, pactId, networkPassphrase: config.networkPassphrase, rpcUrl: config.rpcUrl }),
      CHAIN_TIMEOUT_MS,
      "Stellar RPC simulation",
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Some SDK versions throw on a failed simulation instead of returning it.
    return CONTRACT_ERROR.test(message) ? classifySimulationError(message) : { kind: "unreachable", reason: message };
  }

  const sim = tx.simulation as
    | { error?: unknown; minResourceFee?: string; transactionData?: { build(): xdr.SorobanTransactionData } }
    | undefined;
  if (!sim) return { kind: "unreachable", reason: "the RPC returned no simulation" };
  if (sim.error !== undefined) return classifySimulationError(String(sim.error));
  if (!tx.built) return { kind: "unreachable", reason: "the simulated transaction could not be assembled" };

  return {
    kind: "releasable",
    resourceFeeStroops: String(sim.minResourceFee ?? "0"),
    restores: countRestores(sim.transactionData),
    transaction: tx.built.toXDR(),
  };
}

/** How many archived entries the call must restore first — the reason a quiet pact costs more to free. */
function countRestores(data: { build(): xdr.SorobanTransactionData } | undefined): number {
  try {
    const ext = data?.build().ext();
    if (!ext || ext.switch() !== 1) return 0;
    const v1 = ext.value() as { archivedSorobanEntries(): number[] };
    return v1.archivedSorobanEntries().length;
  } catch {
    return 0;
  }
}

/** Hands a simulated `release` to the facilitator, which pays and submits it. */
export async function submitThroughSponsor(
  sponsor: SponsorConfig | null,
  transaction: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<SponsorResult> {
  if (!sponsor) return { kind: "no-sponsor" };
  let res: Response;
  try {
    res = await withTimeout(
      fetchImpl(`${sponsor.url}/pact/submit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${sponsor.apiKey}` },
        body: JSON.stringify({ network: sponsor.network, transaction }),
      }),
      SPONSOR_TIMEOUT_MS,
      "The sponsor",
    );
  } catch (err) {
    return { kind: "unreachable", reason: err instanceof Error ? err.message : String(err) };
  }

  let body: { success?: unknown; transaction?: unknown; errorReason?: unknown; feeStroops?: unknown };
  try {
    body = (await res.json()) as typeof body;
  } catch {
    return { kind: "unreachable", reason: `the sponsor answered HTTP ${res.status} with something that is not JSON` };
  }

  if (res.ok && body.success === true && typeof body.transaction === "string" && body.transaction) {
    return {
      kind: "submitted",
      txHash: body.transaction,
      feeStroops: typeof body.feeStroops === "number" ? body.feeStroops : null,
    };
  }
  const retry = Number(res.headers.get("retry-after"));
  return {
    kind: "refused",
    status: res.status,
    reason: typeof body.errorReason === "string" && body.errorReason ? body.errorReason : `HTTP ${res.status}`,
    retryAfterSeconds: Number.isFinite(retry) && retry > 0 ? retry : null,
  };
}
