#!/usr/bin/env node
/**
 * Removes the sample rows `seed.sql` inserts, and nothing else. ROADMAP P7-24.
 *
 * For a deployed database that was seeded once: the ids are read out of `seed.sql` itself, so a row the
 * indexer wrote cannot match. Reports what it would delete by default; `--apply` deletes, in one transaction.
 *
 *   DATABASE_URL=postgres://… pnpm db:unseed            # report only
 *   DATABASE_URL=postgres://… pnpm db:unseed --apply
 */
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import pg from "../apps/web/node_modules/pg/lib/index.js";

/** The first column of every row `seed.sql` inserts into `table`. */
export function seededKeys(sql, table) {
  const keys = [];
  for (const statement of sql.replace(/^\s*--.*$/gm, "").split(/^(?=insert into |delete from )/m)) {
    if (!statement.startsWith(`insert into ${table} `)) continue;
    const values = statement.slice(statement.search(/\bvalues\b/) + "values".length);
    for (const [, quoted, bare] of values.matchAll(/^\s*\(\s*(?:'([^']+)'|(\d+))/gm)) keys.push(quoted ?? bare);
  }
  return [...new Set(keys)];
}

/** Batch id and root together: a real batch can share a seeded id, never its root. */
export function seededRoots(sql) {
  const batches = sql.split(/^(?=insert into |delete from )/m).filter((s) => s.startsWith("insert into receipt_batches "));
  return [...new Set(batches.flatMap((s) => [...s.matchAll(/'([0-9a-f]{64})'/g)].map((m) => m[1])))];
}

export async function runUnseed(databaseUrl = process.env.DATABASE_URL, apply = false) {
  if (!databaseUrl) throw new Error("DATABASE_URL environment variable is required.");
  const sql = await readFile(new URL("./seed.sql", import.meta.url), "utf-8");
  const pacts = seededKeys(sql, "pacts");
  const sellers = seededKeys(sql, "sellers");
  const agents = seededKeys(sql, "agents");
  const roots = seededRoots(sql);

  // Children first. A seeded account that has since traded for real keeps its pacts; only its label goes.
  const steps = [
    ["webhook_deliveries", "event_id IN (SELECT id FROM pact_events WHERE pact_id = ANY($1))", pacts],
    ["receipts", "pact_id = ANY($1)", pacts],
    ["verdicts", "pact_id = ANY($1)", pacts],
    ["pact_events", "pact_id = ANY($1)", pacts],
    ["deferred_events", "pact_id = ANY($1)", pacts],
    ["pacts", "pact_id = ANY($1)", pacts],
    ["receipt_batches", "root = ANY($1) AND NOT EXISTS (SELECT 1 FROM receipts r WHERE r.batch_id = receipt_batches.batch_id)", roots],
    ["budgets", "agent = ANY($1)", agents],
    ["agents", "address = ANY($1)", agents],
    ["routes", "seller = ANY($1)", sellers],
    ["sellers", "address = ANY($1)", sellers],
  ];

  const client = new pg.Client({ connectionString: databaseUrl });
  await client.connect();
  const removed = {};
  try {
    await client.query("BEGIN");
    for (const [table, where, keys] of steps) {
      removed[table] = (await client.query(`DELETE FROM ${table} WHERE ${where}`, [keys])).rowCount;
    }
    // The report runs the same deletes and rolls them back, so it cannot differ from what --apply does.
    await client.query(apply ? "COMMIT" : "ROLLBACK");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    await client.end();
  }
  return removed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const apply = process.argv.includes("--apply");
  runUnseed(process.env.DATABASE_URL, apply)
    .then((removed) => {
      console.log(apply ? "Removed sample rows:" : "Sample rows found (nothing deleted; add --apply to delete):");
      for (const [table, n] of Object.entries(removed)) console.log(`  ${table}: ${n}`);
    })
    .catch((err) => {
      console.error("Unseed failed:", err.message);
      process.exit(1);
    });
}
