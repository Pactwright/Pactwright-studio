#!/usr/bin/env node
/**
 * Finds what the old key on `verdicts` lost, and restores what can still be restored. ROADMAP S-42, studio#171.
 *
 * Before migration 011, a pact whose verdict had the same envelope hash as another pact's got no row in
 * `verdicts`, and its receipt was built without the hash, so the receipt's leaf is wrong. The events were
 * always kept, so both can be rebuilt from `pact_events`:
 *
 *   - a missing verdict is stored again;
 *   - a receipt that is still pending gets the right leaf;
 *   - a receipt that is already anchored, or in a batch that is being anchored now, is only listed. Its leaf
 *     is part of a root on the chain, so a maintainer has to decide what to do about it.
 *
 *   DATABASE_URL=postgres://… pnpm db:repair-verdicts            # lists, in a read-only transaction
 *   DATABASE_URL=postgres://… pnpm db:repair-verdicts --apply    # stores the verdicts, rebuilds pending receipts
 *
 * Run `pnpm db:migrate` first. Running this twice changes nothing the second time.
 */
import { fileURLToPath } from "node:url";
import pg from "../apps/web/node_modules/pg/lib/index.js";
// The one implementation of the receipt leaf in Studio. Node 24 loads TypeScript files as they are.
import { computeReceiptLeaf } from "../apps/web/lib/verify.ts";

/** `ANCHOR_LOCK_KEY` in apps/web/lib/anchorer/index.ts: held while a batch is planned and anchored. */
export const ANCHOR_LOCK_KEY = 849204820;

const MISSING_VERDICTS = `
  SELECT DISTINCT ON (e.pact_id) trim(e.pact_id) AS pact_id, e.data
    FROM pact_events e
   WHERE e.stage = 'verdict'
     AND NOT EXISTS (SELECT 1 FROM verdicts v WHERE v.pact_id = e.pact_id AND v.milestone = 'delivery')
   ORDER BY e.pact_id, e.id`;

// A metered pact closed by its meter has no envelope in its leaf, so those receipts are right as they are.
const RECEIPTS_WITHOUT_HASH = `
  SELECT DISTINCT ON (r.leaf) trim(r.leaf) AS leaf, trim(r.pact_id) AS pact_id, r.transition, r.ledger, r.batch_id::text AS batch_id,
         r.to_seller_stroops::text AS to_seller, r.to_buyer_stroops::text AS to_buyer, e.data->>'envelope_hash' AS envelope_hash
    FROM receipts r
    JOIN pact_events e ON e.pact_id = r.pact_id AND e.stage = 'verdict'
   WHERE r.envelope_hash IS NULL
     AND r.transition IN ('settled', 'released')
     AND NOT EXISTS (SELECT 1 FROM pact_events m WHERE m.pact_id = r.pact_id AND m.stage = 'meter_closed')
   ORDER BY r.leaf, e.id`;

/** What a `verdict` event says, as the indexer stores it (apps/web/lib/indexer). */
export function verdictFromEvent(data) {
  return {
    envelopeHash: data.envelope_hash,
    verdict: Number(data.verdict) === 1 ? "ALLOW" : "DENY",
    amountStroops: String(data.amount),
  };
}

/** Sorts the receipts by what may be done with them, and works out the leaf each should have had. */
export function sortReceipts(rows, plannedLeaves) {
  const sorted = { pending: [], beingAnchored: [], anchored: [], unreadable: [] };
  for (const row of rows) {
    const receipt = { leaf: row.leaf, pactId: row.pact_id, envelopeHash: row.envelope_hash, batchId: row.batch_id };
    try {
      if (row.ledger === null || row.to_seller === null || row.to_buyer === null) throw new Error("its ledger or amounts were never stored");
      receipt.rightLeaf = computeReceiptLeaf({
        pactId: row.pact_id,
        transition: row.transition,
        toSeller: row.to_seller,
        toBuyer: row.to_buyer,
        envelopeHash: row.envelope_hash,
        ledger: row.ledger,
      });
    } catch (err) {
      sorted.unreadable.push({ ...receipt, reason: err instanceof Error ? err.message : String(err) });
      continue;
    }
    if (row.batch_id !== null) sorted.anchored.push(receipt);
    else if (plannedLeaves.has(row.leaf)) sorted.beingAnchored.push(receipt);
    else sorted.pending.push(receipt);
  }
  return sorted;
}

export async function repairVerdicts(databaseUrl = process.env.DATABASE_URL, apply = false) {
  if (!databaseUrl) throw new Error("DATABASE_URL environment variable is required.");
  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  try {
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY");
    if (apply) {
      const key = await client.query(
        `SELECT string_agg(a.attname, ',' ORDER BY a.attname) AS columns
           FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)
          WHERE i.indrelid = 'verdicts'::regclass AND i.indisprimary`,
      );
      if (key.rows[0]?.columns !== "milestone,pact_id") {
        throw new Error("migration 011 has not been applied to this database; run `pnpm db:migrate` first");
      }
      // Without this, an anchoring run could pick up a leaf while it is being replaced.
      const lock = await client.query("SELECT pg_try_advisory_xact_lock($1) AS held", [ANCHOR_LOCK_KEY]);
      if (!lock.rows[0].held) throw new Error("an anchoring run is in progress; try again in a few minutes");
    }

    const verdicts = (await client.query(MISSING_VERDICTS)).rows.map((r) => ({ pactId: r.pact_id, data: r.data, ...verdictFromEvent(r.data) }));
    const planned = await client.query("SELECT jsonb_array_elements_text(leaves) AS leaf FROM anchor_plans");
    const receipts = sortReceipts((await client.query(RECEIPTS_WITHOUT_HASH)).rows, new Set(planned.rows.map((r) => r.leaf)));

    if (apply) {
      for (const v of verdicts) {
        await client.query(
          `INSERT INTO verdicts (envelope_hash, pact_id, milestone, verdict, amount, envelope, attested)
           VALUES ($1, $2, 'delivery', $3, $4::numeric / 10000000, $5, true)`,
          [v.envelopeHash, v.pactId, v.verdict, v.amountStroops, JSON.stringify(v.data)],
        );
      }
      for (const r of receipts.pending) {
        await client.query("UPDATE receipts SET leaf = $2, envelope_hash = $3 WHERE leaf = $1 AND batch_id IS NULL", [r.leaf, r.rightLeaf, r.envelopeHash]);
      }
    }
    await client.query(apply ? "COMMIT" : "ROLLBACK");
    return { verdicts, receipts };
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
}

/** The report, as lines. Every id is printed whole, so it can be looked up. */
export function report({ verdicts, receipts }, apply) {
  const section = (title, items, line) => [`${title}: ${items.length}`, ...items.map((i) => `  ${line(i)}`)];
  return [
    ...section(apply ? "Verdicts stored" : "Verdicts that were never stored", verdicts, (v) => `pact ${v.pactId}  ${v.verdict}  envelope ${v.envelopeHash}`),
    ...section(apply ? "Pending receipts rebuilt" : "Pending receipts with a wrong leaf", receipts.pending, (r) => `pact ${r.pactId}  leaf ${r.leaf} -> ${r.rightLeaf}`),
    ...section("Receipts in a batch that is being anchored now, not changed", receipts.beingAnchored, (r) => `pact ${r.pactId}  leaf ${r.leaf}`),
    ...section(
      "Anchored receipts with a wrong leaf, not changed: a maintainer has to decide",
      receipts.anchored,
      (r) => `pact ${r.pactId}  batch ${r.batchId}  leaf ${r.leaf}, should have been ${r.rightLeaf}`,
    ),
    ...section("Receipts whose leaf could not be worked out, not changed", receipts.unreadable, (r) => `pact ${r.pactId}  leaf ${r.leaf}  (${r.reason})`),
    apply ? "Done." : "Nothing was changed. Add --apply to store the verdicts and rebuild the pending receipts.",
  ];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const apply = process.argv.includes("--apply");
  repairVerdicts(process.env.DATABASE_URL, apply)
    .then((found) => console.log(report(found, apply).join("\n")))
    .catch((err) => {
      console.error("Repair failed, nothing was changed:", err.message);
      process.exit(1);
    });
}
