/**
 * Exact-refund pacts (ADR-026): read the facilitator's record of them, and store only what checks out.
 *
 * The facilitator lists each exact settlement that a Pactwright seller named a pact for, with the seller's
 * terms as given. Nothing from it is trusted: Studio recomputes the condition hash and the pact id itself
 * (`lib/pact-id.ts`, pinned to the contracts' vectors) and reads the transaction from Horizon, requiring a
 * successful USDC transfer of exactly that amount from the payer to the payee. A record that fails a check
 * is skipped and reported; a source that cannot be reached stops the pass where it is, so nothing is lost.
 */
import { Asset, Networks, StrKey } from "@stellar/stellar-sdk";
import { db } from "@/lib/db";
import { conditionHashOf, pactIdOf } from "@/lib/pact-id";

type Pool = ReturnType<typeof db>;

export interface FacilitatorPact {
  cursor: number;
  pactId: string;
  network: string;
  payer: string | null;
  payTo: string;
  asset: string;
  amount: string;
  txHash: string;
  pactwright: Record<string, unknown>;
}

/** What Horizon says a transaction moved. */
export interface TransferFacts {
  successful: boolean;
  ledger: number;
  transfers: { from: string; to: string; assetCode: string; assetIssuer: string; amount: string }[];
}

export interface ExactPactDeps {
  network: "stellar:testnet" | "stellar:pubnet";
  usdcIssuer: string;
  /** One page from the facilitator, oldest first. Throws when it cannot be read. */
  page(after: number): Promise<{ items: FacilitatorPact[]; next: number | null }>;
  /** The transaction's transfers, or null when Horizon has no such transaction. Throws when unreachable. */
  transfers(txHash: string): Promise<TransferFacts | null>;
}

export interface CheckedPact {
  pactId: string;
  buyer: string;
  seller: string;
  resourceUrl: string;
  cap: string;
  conditionHash: string;
  condition: Record<string, unknown>;
  txHash: string;
  ledger: number;
}

const HEX64 = /^[0-9a-f]{64}$/;
const USDC_ISSUERS = {
  "stellar:testnet": "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  "stellar:pubnet": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
} as const;

/** "100000" stroops → "0.0100000", the form Horizon and the `numeric(30,7)` columns use. */
export function stroopsToDecimal(stroops: string): string {
  const v = BigInt(stroops);
  const whole = v / 10_000_000n;
  const frac = (v % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

const PASSPHRASES = { "stellar:testnet": Networks.TESTNET, "stellar:pubnet": Networks.PUBLIC } as const;

/** The USDC SAC for this issuer on this network: the contract an exact-refund pact id commits to (ADR-027). */
export function usdcSacOf(network: ExactPactDeps["network"], usdcIssuer: string): string {
  return new Asset("USDC", usdcIssuer).contractId(PASSPHRASES[network]);
}

/** The checks that need no network. Returns the pact without its ledger, or why it is refused. Pure. */
export function checkTerms(item: FacilitatorPact, deps: Pick<ExactPactDeps, "network" | "usdcIssuer">): { ok: true; pact: Omit<CheckedPact, "ledger"> } | { ok: false; reason: string } {
  const t = item.pactwright ?? {};
  if (item.network !== deps.network) return { ok: false, reason: `settled on ${item.network}, not ${deps.network}` };
  if (t.mode !== "exact-refund") return { ok: false, reason: "not an exact-refund pact" };
  if (!item.payer || !StrKey.isValidEd25519PublicKey(item.payer)) return { ok: false, reason: "no payer account" };
  if (!StrKey.isValidEd25519PublicKey(item.payTo)) return { ok: false, reason: "the payee is not an account" };
  if (item.payer === item.payTo) return { ok: false, reason: "payer and payee are the same account" };
  if (typeof t.nonce !== "string" || !/^\d{1,20}$/.test(t.nonce)) return { ok: false, reason: "no nonce" };
  if (typeof t.condition !== "object" || t.condition === null || Array.isArray(t.condition)) return { ok: false, reason: "no condition" };
  if (!/^\d{1,30}$/.test(item.amount) || BigInt(item.amount) <= 0n) return { ok: false, reason: "the amount is not a positive whole number of stroops" };
  if (!HEX64.test(item.txHash.toLowerCase())) return { ok: false, reason: "no transaction hash" };
  // The id commits to the token contract; Studio derives it from the issuer it trusts, not from the record.
  const usdcSac = usdcSacOf(deps.network, deps.usdcIssuer);
  if (item.asset !== usdcSac) return { ok: false, reason: "the payment token is not this network's USDC" };

  const condition = t.condition as Record<string, unknown>;
  const conditionHash = conditionHashOf(condition);
  if (typeof t.conditionHash === "string" && t.conditionHash.toLowerCase() !== conditionHash) {
    return { ok: false, reason: "the condition does not hash to the stated condition hash" };
  }
  let nonce: bigint;
  try {
    nonce = BigInt(t.nonce);
    if (nonce > 0xffff_ffff_ffff_ffffn) throw new Error();
  } catch {
    return { ok: false, reason: "the nonce is not a u64" };
  }
  const derived = pactIdOf(usdcSac, item.payer, item.payTo, nonce, conditionHash);
  if (derived !== item.pactId.toLowerCase()) return { ok: false, reason: "the pact id is not derived from the token, payer, payee, nonce and condition" };

  const resourceUrl = typeof t.resourceUrl === "string" && t.resourceUrl.length <= 2048 ? t.resourceUrl : "";
  return {
    ok: true,
    pact: { pactId: derived, buyer: item.payer, seller: item.payTo, resourceUrl, cap: stroopsToDecimal(item.amount), conditionHash, condition, txHash: item.txHash.toLowerCase() },
  };
}

/** Whether the transaction moved exactly the cap in USDC from the buyer to the seller. Pure. */
export function transferMatches(facts: TransferFacts, pact: Omit<CheckedPact, "ledger">, usdcIssuer: string): string | null {
  if (!facts.successful) return "the transaction failed on-chain";
  const hit = facts.transfers.some(
    (t) => t.from === pact.buyer && t.to === pact.seller && t.assetCode === "USDC" && t.assetIssuer === usdcIssuer && t.amount === pact.cap,
  );
  return hit ? null : `no USDC transfer of ${pact.cap} from the buyer to the seller in that transaction`;
}

export interface ExactPactPass {
  read: number;
  stored: number;
  skipped: { pactId: string; reason: string }[];
  /** Set when a source could not be read; the cursor stays before that record. */
  stoppedAt?: { cursor: number; reason: string };
}

/** One pass: read pages after the cursor, store what checks out, move the cursor. */
export async function syncExactPacts(deps: ExactPactDeps, pool: Pool = db(), maxPages = 5): Promise<ExactPactPass> {
  const result: ExactPactPass = { read: 0, stored: 0, skipped: [] };
  const row = await pool.query<{ last_cursor: string }>("SELECT last_cursor::text FROM exact_pact_cursor WHERE id");
  let after = row.rows[0] ? Number(row.rows[0].last_cursor) : 0;

  for (let p = 0; p < maxPages; p++) {
    let page: Awaited<ReturnType<ExactPactDeps["page"]>>;
    try {
      page = await deps.page(after);
    } catch (err) {
      result.stoppedAt = { cursor: after, reason: `the facilitator could not be read: ${err instanceof Error ? err.message : String(err)}` };
      break;
    }
    for (const item of page.items) {
      result.read++;
      const checked = checkTerms(item, deps);
      if (!checked.ok) {
        result.skipped.push({ pactId: String(item.pactId), reason: checked.reason });
        after = item.cursor;
        continue;
      }
      let facts: TransferFacts | null;
      try {
        facts = await deps.transfers(checked.pact.txHash);
      } catch (err) {
        result.stoppedAt = { cursor: after, reason: `Horizon could not be read: ${err instanceof Error ? err.message : String(err)}` };
        break;
      }
      const problem = facts ? transferMatches(facts, checked.pact, deps.usdcIssuer) : "Horizon has no such transaction";
      if (problem || !facts) {
        result.skipped.push({ pactId: checked.pact.pactId, reason: problem ?? "no transaction" });
        after = item.cursor;
        continue;
      }
      await store({ ...checked.pact, ledger: facts.ledger }, pool);
      result.stored++;
      after = item.cursor;
    }
    await pool.query(
      "INSERT INTO exact_pact_cursor (id, last_cursor) VALUES (true, $1) ON CONFLICT (id) DO UPDATE SET last_cursor = EXCLUDED.last_cursor",
      [after],
    );
    if (result.stoppedAt || page.next === null) break;
  }
  for (const s of result.skipped) console.warn(`exact-refund pact ${s.pactId.slice(0, 12)} not shown: ${s.reason}`);
  return result;
}

async function store(p: CheckedPact, pool: Pool): Promise<void> {
  await pool.query(
    `INSERT INTO pacts (pact_id, mode, buyer, seller, resource_url, cap, condition_hash, condition, metered, state, to_seller)
     VALUES ($1, 'exact-refund', $2, $3, $4, $5, $6, $7, false, 'paid', $5)
     ON CONFLICT (pact_id) DO NOTHING`,
    [p.pactId, p.buyer, p.seller, p.resourceUrl, p.cap, p.conditionHash, JSON.stringify(p.condition)],
  );
  await pool.query(
    `INSERT INTO pact_events (pact_id, stage, tx_hash, ledger, data) VALUES ($1, 'paid', $2, $3, $4)
     ON CONFLICT (tx_hash, stage, pact_id) DO NOTHING`,
    [p.pactId, p.txHash, p.ledger, JSON.stringify({ source: "facilitator", toSeller: p.cap, checked: "pact id recomputed; transfer read from Horizon" })],
  );
}

// ------------------------------------------------------------------------------------------ real deps

interface HorizonOperation {
  type: string;
  asset_balance_changes?: { type: string; from?: string; to?: string; asset_code?: string; asset_issuer?: string; amount: string }[];
}

/** The real sources, from the environment, or the names of what is missing. */
export function exactPactDeps(env: NodeJS.ProcessEnv = process.env, fetchImpl: typeof fetch = globalThis.fetch): ExactPactDeps | string[] {
  const facilitator = env.FACILITATOR_URL?.trim().replace(/\/+$/, "");
  if (!facilitator) return ["FACILITATOR_URL"];
  const network = env.STELLAR_NETWORK === "pubnet" || env.NEXT_PUBLIC_STELLAR_NETWORK === "pubnet" ? "stellar:pubnet" : "stellar:testnet";
  const horizon = (env.HORIZON_URL?.trim() || (network === "stellar:pubnet" ? "https://horizon.stellar.org" : "https://horizon-testnet.stellar.org")).replace(/\/+$/, "");
  const get = async (url: string) => fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(15_000) });
  return {
    network,
    usdcIssuer: env.USDC_ISSUER?.trim() || USDC_ISSUERS[network],
    async page(after) {
      const res = await get(`${facilitator}/pactwright/exact-pacts?after=${after}&limit=100`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return (await res.json()) as { items: FacilitatorPact[]; next: number | null };
    },
    async transfers(txHash) {
      const tx = await get(`${horizon}/transactions/${txHash}`);
      if (tx.status === 404) return null;
      if (!tx.ok) throw new Error(`HTTP ${tx.status}`);
      const t = (await tx.json()) as { successful: boolean; ledger: number };
      const ops = await get(`${horizon}/transactions/${txHash}/operations?limit=50`);
      if (!ops.ok) throw new Error(`HTTP ${ops.status}`);
      const records = ((await ops.json()) as { _embedded?: { records?: HorizonOperation[] } })._embedded?.records ?? [];
      return {
        successful: t.successful,
        ledger: t.ledger,
        transfers: records.flatMap((o) =>
          (o.asset_balance_changes ?? [])
            .filter((c) => c.type === "transfer" && c.from && c.to)
            .map((c) => ({ from: c.from!, to: c.to!, assetCode: c.asset_code ?? "", assetIssuer: c.asset_issuer ?? "", amount: c.amount })),
        ),
      };
    },
  };
}
