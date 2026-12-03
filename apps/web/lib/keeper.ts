/**
 * The keepers: one scheduled pass that keeps the `pact` contract alive and returns escrow that is due.
 * ADR-024.
 *
 * TTL. A Soroban contract's instance and code are archived once their time-to-live runs out, and the next
 * caller pays to restore them: on testnet on 2026-11-30 that was about 11.8 XLM, paid by whoever happened
 * to call next. The contract extends its own instance when it is used, but a quiet month is longer than
 * that extension. The keeper reads how long both have left and extends them before they run out.
 *
 * Release. A pact past its deadlines waits until someone calls `release`. The keeper calls it, for every
 * pact the chain confirms is releasable. The money can only go to the buyer: the keeper's key pays the fee
 * and nothing else.
 *
 * Every action is simulated first and nothing that fails simulation is sent. Each run is bounded, and
 * reports what it did, what it skipped and why.
 */
import {

  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { chainConfig, invoke, server, type ChainConfig } from "@/lib/chain";
import { loadEscrowPacts, sortBoard, type BoardPact } from "@/lib/release-board";
import { attemptRelease, type ReleaseOutcome } from "@/lib/release-attempt";
import { checkRelease, currentLedger, sponsorConfig } from "@/lib/release-chain";

const DAY_LEDGERS = 17_280;
/** Extend when less than this is left. Two weeks: a fortnight of missed runs still leaves margin. */
export const TTL_THRESHOLD_LEDGERS = 14 * DAY_LEDGERS;

/** `KEEPER_TTL_THRESHOLD_LEDGERS` overrides the threshold; anything that is not a positive integer is ignored. */
export function ttlThreshold(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.KEEPER_TTL_THRESHOLD_LEDGERS);
  return Number.isInteger(n) && n > 0 ? n : TTL_THRESHOLD_LEDGERS;
}
/** How far to extend to. Two months is well under testnet's maximum TTL. */
export const TTL_EXTEND_TO_LEDGERS = 60 * DAY_LEDGERS;
/** Releases per run. A backlog clears over a few runs instead of one long request. */
export const RELEASES_PER_RUN = 10;

export type KeeperKey = { ok: true; key: Keypair } | { ok: false; reason: string };

/**
 * The key that pays the keepers' fees. `KEEPER_SECRET` if set, otherwise the anchorer's key, which already
 * pays Studio's anchoring fees on test networks. Never a raw key on pubnet, as for the anchorer.
 */
export function keeperKey(env: NodeJS.ProcessEnv = process.env): KeeperKey {
  if (env.STELLAR_NETWORK?.trim() === "pubnet") return { ok: false, reason: "a raw keeper key is refused on pubnet" };
  const secret = env.KEEPER_SECRET?.trim() || env.ANCHORER_SECRET?.trim();
  if (!secret) return { ok: false, reason: "no KEEPER_SECRET or ANCHORER_SECRET to pay fees with" };
  try {
    return { ok: true, key: Keypair.fromSecret(secret) };
  } catch {
    return { ok: false, reason: "KEEPER_SECRET is not a valid secret key" };
  }
}

// ---------------------------------------------------------------------------------------------- TTL

export interface EntryTtl {
  entry: "instance" | "code";
  /** Last ledger the entry is live for; null when it was not found at all. */
  liveUntil: number | null;
  /** Ledgers left; negative once archived. */
  remaining: number | null;
}

export type TtlAction =
  | { kind: "healthy"; entries: EntryTtl[] }
  | { kind: "extended"; entries: EntryTtl[]; restored: boolean; txHashes: string[]; extendedTo: number }
  | { kind: "skipped"; reason: string; entries: EntryTtl[] }
  | { kind: "failed"; reason: string; entries: EntryTtl[] };

/** The instance and code ledger keys of a contract, read from the chain. */
async function contractKeys(s: rpc.Server, contractId: string): Promise<{ instance: xdr.LedgerKey; code: xdr.LedgerKey | null }> {
  const instance = new Contract(contractId).getFootprint();
  const res = await s.getLedgerEntries(instance);
  const data = res.entries[0]?.val.contractData();
  const executable = data?.val().instance().executable();
  const hash = executable && executable.switch().name === "contractExecutableWasm" ? executable.wasmHash() : null;
  return { instance, code: hash ? xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash })) : null };
}

export async function readTtl(s: rpc.Server, contractId: string, now: number): Promise<{ entries: EntryTtl[]; keys: xdr.LedgerKey[] }> {
  const { instance, code } = await contractKeys(s, contractId);
  const keys = code ? [instance, code] : [instance];
  const res = await s.getLedgerEntries(...keys);
  const live = new Map(res.entries.map((e) => [e.key.toXDR("base64"), e.liveUntilLedgerSeq ?? null]));
  const entries: EntryTtl[] = keys.map((key, i) => {
    const liveUntil = live.get(key.toXDR("base64")) ?? null;
    return { entry: i === 0 ? "instance" : "code", liveUntil, remaining: liveUntil == null ? null : liveUntil - now };
  });
  return { entries, keys };
}

/** Pure: whether the entries need extending. Exported for tests. */
export function needsExtension(entries: EntryTtl[], threshold = TTL_THRESHOLD_LEDGERS): { extend: boolean; restore: boolean } {
  const restore = entries.some((e) => e.remaining != null && e.remaining < 0);
  const extend = restore || entries.some((e) => e.remaining != null && e.remaining < threshold);
  return { extend, restore };
}

export async function keepContractAlive(config: ChainConfig, key: KeeperKey, now: number, threshold = TTL_THRESHOLD_LEDGERS): Promise<TtlAction> {
  const s = server(config);
  let read: Awaited<ReturnType<typeof readTtl>>;
  try {
    read = await readTtl(s, config.pactContractId, now);
  } catch (err) {
    return { kind: "failed", reason: `could not read the contract's TTL: ${message(err)}`, entries: [] };
  }
  const { entries, keys } = read;
  if (entries.some((e) => e.liveUntil == null)) {
    return { kind: "failed", reason: "the contract's instance or code was not found on this network", entries };
  }
  const plan = needsExtension(entries, threshold);
  if (!plan.extend) return { kind: "healthy", entries };
  if (!key.ok) return { kind: "skipped", reason: key.reason, entries };

  const txHashes: string[] = [];
  try {
    if (plan.restore) txHashes.push(await footprintOp(s, config, key.key, keys, "restore"));
    txHashes.push(await footprintOp(s, config, key.key, keys, "extend"));
  } catch (err) {
    return { kind: "failed", reason: message(err), entries };
  }
  return { kind: "extended", entries, restored: plan.restore, txHashes, extendedTo: now + TTL_EXTEND_TO_LEDGERS };
}

/** One RestoreFootprint or ExtendFootprintTTL transaction over `keys`, simulated, signed and confirmed. */
async function footprintOp(s: rpc.Server, config: ChainConfig, signer: Keypair, keys: xdr.LedgerKey[], kind: "restore" | "extend"): Promise<string> {
  const account = await s.getAccount(signer.publicKey());
  const data = new SorobanDataBuilder();
  // Restore writes the entries back; extend only reads them.
  if (kind === "restore") data.setReadWrite(keys);
  else data.setReadOnly(keys);
  const op = kind === "restore" ? Operation.restoreFootprint({}) : Operation.extendFootprintTtl({ extendTo: TTL_EXTEND_TO_LEDGERS });
  const built = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: config.networkPassphrase })
    .setSorobanData(data.build())
    .addOperation(op)
    .setTimeout(60)
    .build();
  const tx = await s.prepareTransaction(built);
  tx.sign(signer);
  const sent = await s.sendTransaction(tx);
  if (sent.status === "ERROR") throw new Error(`${kind} was rejected by the network`);
  const final = await s.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${kind} transaction ${sent.hash} ${final.status}`);
  return sent.hash;
}

// ---------------------------------------------------------------------------------------------- release

export interface ReleaseRecord {
  pactId: string;
  outcome: "released" | "already-closed" | "not-releasable" | "failed";
  via?: "sponsor" | "keeper";
  txHash?: string;
  reason?: string;
}

export interface ReleaseRun {
  due: number;
  attempted: number;
  records: ReleaseRecord[];
  /** Due pacts left for the next run, because of the per-run limit. */
  deferred: number;
  skipped?: string;
}

export interface ReleaseDeps {
  load?: () => Promise<BoardPact[]>;
  /** Releases through the sponsor; defaults to the same function the release button uses. */
  viaSponsor?: (pactId: string) => Promise<ReleaseOutcome>;
  /** Releases with the keeper's own key. */
  viaKeeper?: (pactId: string) => Promise<{ txHash: string }>;
  simulate?: (pactId: string) => Promise<"releasable" | "closed" | "not-releasable" | "unreachable">;
}

export async function releaseDue(config: ChainConfig, key: KeeperKey, now: number, env: NodeJS.ProcessEnv, deps: ReleaseDeps = {}): Promise<ReleaseRun> {
  const rows = await (deps.load ?? loadEscrowPacts)();
  const { open } = sortBoard(rows, now);
  const due = open.map((r) => r.pact.pact_id.trim());
  const batch = due.slice(0, RELEASES_PER_RUN);
  const sponsored = sponsorConfig(env) !== null;
  if (batch.length > 0 && !sponsored && !key.ok) {
    return { due: due.length, attempted: 0, records: [], deferred: due.length, skipped: `no sponsor, and ${key.reason}` };
  }

  const simulate =
    deps.simulate ??
    (async (pactId: string) => {
      const check = await checkRelease(config, pactId);
      return check.kind === "releasable" ? "releasable" : check.kind === "closed-on-chain" ? "closed" : check.kind === "unreachable" ? "unreachable" : "not-releasable";
    });
  const viaSponsor = deps.viaSponsor ?? ((pactId: string) => attemptRelease(pactId, "keeper", { env }));
  const viaKeeper =
    deps.viaKeeper ?? (async (pactId: string) => ({ txHash: (await invoke(config, (key as { key: Keypair }).key, config.pactContractId, "release", [xdr.ScVal.scvBytes(Buffer.from(pactId, "hex"))])).txHash }));

  const records: ReleaseRecord[] = [];
  for (const pactId of batch) {
    // The index can be hours behind; only the chain's answer decides.
    const sim = await simulate(pactId).catch(() => "unreachable" as const);
    if (sim === "closed") {
      records.push({ pactId, outcome: "already-closed" });
      continue;
    }
    if (sim !== "releasable") {
      records.push({ pactId, outcome: sim === "unreachable" ? "failed" : "not-releasable", reason: sim === "unreachable" ? "the chain did not answer" : undefined });
      continue;
    }
    if (sponsored) {
      const out = await viaSponsor(pactId);
      if (out.kind === "submitted") {
        records.push({ pactId, outcome: "released", via: "sponsor", txHash: out.txHash });
        continue;
      }
      // A refused sponsor (fee ceiling, rate limit) falls back to the keeper key when there is one.
      if (!key.ok) {
        records.push({ pactId, outcome: "failed", via: "sponsor", reason: out.kind });
        continue;
      }
    }
    try {
      const { txHash } = await viaKeeper(pactId);
      records.push({ pactId, outcome: "released", via: "keeper", txHash });
    } catch (err) {
      records.push({ pactId, outcome: "failed", via: "keeper", reason: message(err).slice(0, 200) });
    }
  }
  return { due: due.length, attempted: batch.length, records, deferred: Math.max(0, due.length - batch.length) };
}

// ---------------------------------------------------------------------------------------------- run

export interface KeeperReport {
  ledger: number;
  keeper: string | null;
  ttl: TtlAction;
  release: ReleaseRun;
}

export async function runKeepers(env: NodeJS.ProcessEnv = process.env, deps: ReleaseDeps = {}): Promise<KeeperReport> {
  const config = chainConfig(env);
  const ledger = await currentLedger(config);
  if (!ledger.ok) throw new Error(`the chain did not answer: ${ledger.reason}`);
  const now = ledger.ledger.sequence;
  const key = keeperKey(env);
  // Keep the contract alive first: a release against an archived contract pays the restore itself.
  const ttl = await keepContractAlive(config, key, now, ttlThreshold(env));
  const release = await releaseDue(config, key, now, env, deps);
  return { ledger: now, keeper: key.ok ? key.key.publicKey() : null, ttl, release };
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

