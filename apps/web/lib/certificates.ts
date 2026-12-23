/**
 * Certificate queries and formatting. ROADMAP S-05.
 * Matches CertificateSchema from @pactwright-kit/core.
 */
import { db } from "@/lib/db";
import { chainConfig, readContract } from "@/lib/chain";
import { sponsorAccount } from "@/lib/ops/measure";
import { xdr } from "@stellar/stellar-sdk";

export interface CertificateResponse {
  pactId: string;
  transition: "paid" | "settled" | "released" | "refunded";
  toSeller: string;
  toBuyer: string;
  envelopeHash?: string;
  leaf: string;
  /** The leaf's exact inputs, so anyone can recompute `leaf` (amounts in stroops). */
  leafInput: {
    transition: string;
    toSellerStroops: string;
    toBuyerStroops: string;
    envelopeHash: string | null;
    ledger: number | null;
  };
  status: "pending" | "anchored";
  proof?: string[];
  /** ReceiptAnchor batch id: pass it with `leaf` and `proof` to `verify_receipt`. */
  batchId?: number;
  root?: string;
  receiptAnchor: string;
  anchorTx?: string;
  anchoredLedger?: number;
  onChainVerified?: boolean;
  txs: Array<{ stage: string; hash: string }>;
}

export async function verifyCertificateOnChain(params: {
  batchId: number;
  leaf: string;
  proof: string[];
  receiptAnchorId?: string;
}): Promise<{ verified: boolean; error?: string }> {
  try {
    const config = chainConfig();
    const anchorId = params.receiptAnchorId ?? config.receiptAnchorId;
    const res = await readContract(config, sponsorAccount(), anchorId, "verify_receipt", [
      xdr.ScVal.scvU64(new xdr.Uint64(BigInt(params.batchId))),
      xdr.ScVal.scvBytes(Buffer.from(params.leaf.trim(), "hex")),
      xdr.ScVal.scvVec(params.proof.map((p) => xdr.ScVal.scvBytes(Buffer.from(p, "hex")))),
    ]);
    return { verified: Boolean(res) };
  } catch (err) {
    return { verified: false, error: err instanceof Error ? err.message : String(err) };
  }
}

export async function getCertificateById(id: string): Promise<CertificateResponse | null> {
  const pool = db();
  const receiptResult = await pool.query(
    `SELECT
       r.leaf,
       r.pact_id,
       r.transition,
       r.batch_id,
       r.proof,
       r.to_seller_stroops,
       r.to_buyer_stroops,
       r.envelope_hash,
       r.ledger,
       p.to_seller,
       p.to_buyer,
       b.root,
       b.anchor_tx,
       b.anchored_ledger
     FROM receipts r
     JOIN pacts p ON r.pact_id = p.pact_id
     LEFT JOIN receipt_batches b ON r.batch_id = b.batch_id
     WHERE r.pact_id = $1 OR r.leaf = $1
     ORDER BY (r.batch_id IS NOT NULL) DESC, r.leaf ASC
     LIMIT 1`,
    [id]
  );

  if (receiptResult.rows.length === 0) {
    return null;
  }

  const row = receiptResult.rows[0];

  const eventsResult = await pool.query<{ stage: string; tx_hash: string }>(
    "SELECT stage, tx_hash FROM pact_events WHERE pact_id = $1 AND tx_hash IS NOT NULL ORDER BY id ASC",
    [row.pact_id]
  );

  const isAnchored = row.batch_id != null && row.root != null;
  const proof = Array.isArray(row.proof) ? (row.proof as string[]) : undefined;

  let onChainVerified: boolean | undefined;
  if (isAnchored && row.batch_id != null && proof) {
    const onChain = await verifyCertificateOnChain({
      batchId: Number(row.batch_id),
      leaf: row.leaf.trim(),
      proof,
    });
    onChainVerified = onChain.verified;
  }

  return {
    pactId: row.pact_id.trim(),
    transition: row.transition,
    toSeller: String(row.to_seller),
    toBuyer: String(row.to_buyer),
    envelopeHash: row.envelope_hash ? row.envelope_hash.trim() : undefined,
    leaf: row.leaf.trim(),
    leafInput: {
      transition: row.transition,
      toSellerStroops: row.to_seller_stroops != null ? String(row.to_seller_stroops) : "0",
      toBuyerStroops: row.to_buyer_stroops != null ? String(row.to_buyer_stroops) : "0",
      envelopeHash: row.envelope_hash ? row.envelope_hash.trim() : null,
      ledger: row.ledger != null ? Number(row.ledger) : null,
    },
    status: isAnchored ? "anchored" : "pending",
    proof: isAnchored ? proof : undefined,
    batchId: isAnchored && row.batch_id != null ? Number(row.batch_id) : undefined,
    root: isAnchored && row.root ? row.root.trim() : undefined,
    receiptAnchor: receiptAnchorId(),
    anchorTx: isAnchored && row.anchor_tx ? row.anchor_tx.trim() : undefined,
    anchoredLedger: isAnchored && row.anchored_ledger != null ? Number(row.anchored_ledger) : undefined,
    onChainVerified,
    txs: eventsResult.rows.map((e) => ({
      stage: e.stage,
      hash: e.tx_hash,
    })),
  };
}

function receiptAnchorId(): string {
  const id = process.env.RECEIPT_ANCHOR_ID?.trim();
  if (!id) return "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
  return id;
}
