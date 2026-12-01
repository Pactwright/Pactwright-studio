/**
 * A buyer's statement: every indexed pact an account paid for, with where the money went and a link to each
 * receipt's certificate. For bookkeeping: it can be opened in a spreadsheet or read by a program.
 *
 * "An account" covers both cases a person means by it: a buyer account itself, or a principal, in which case
 * the pacts of every agent registered to that principal are included.
 */
import { db } from "@/lib/db";
import type { Mode, PactState } from "@/lib/types";

export const STATEMENT_LIMIT = 5000;
export const ADDRESS = /^G[A-Z2-7]{55}$/;

export interface StatementRow {
  pactId: string;
  openedAt: Date;
  lastChangedAt: Date;
  state: PactState;
  mode: Mode;
  buyer: string;
  seller: string;
  /** Decimal USDC strings, exact. */
  cap: string;
  toSeller: string;
  toBuyer: string;
  /** One per receipt: a pact has a receipt for each final outcome. */
  certificates: { leaf: string; transition: string; anchored: boolean }[];
}

export interface Statement {
  account: string;
  /** Agents registered to this principal, when it is one. */
  agents: string[];
  rows: StatementRow[];
  truncated: boolean;
}

interface Row {
  pact_id: string;
  created_at: Date;
  updated_at: Date;
  state: PactState;
  mode: Mode;
  buyer: string;
  seller: string;
  cap: string;
  to_seller: string;
  to_buyer: string;
  certificates: { leaf: string; transition: string; anchored: boolean }[] | null;
}

export async function readStatement(account: string): Promise<Statement> {
  const pool = db();
  const agents = (await pool.query<{ address: string }>("SELECT address FROM agents WHERE principal = $1 ORDER BY address", [account])).rows.map((r) => r.address);
  const buyers = [account, ...agents];

  const { rows } = await pool.query<Row>(
    `SELECT p.pact_id, p.created_at, p.updated_at, p.state, p.mode, p.buyer, p.seller, p.cap, p.to_seller, p.to_buyer,
            (SELECT json_agg(json_build_object('leaf', r.leaf, 'transition', r.transition, 'anchored', r.batch_id IS NOT NULL) ORDER BY r.leaf)
               FROM receipts r WHERE r.pact_id = p.pact_id) AS certificates
       FROM pacts p
      WHERE p.buyer = ANY($1)
      ORDER BY p.created_at ASC, p.pact_id ASC
      LIMIT $2`,
    [buyers, STATEMENT_LIMIT + 1],
  );

  const truncated = rows.length > STATEMENT_LIMIT;
  return {
    account,
    agents,
    truncated,
    rows: rows.slice(0, STATEMENT_LIMIT).map((r) => ({
      pactId: r.pact_id.trim(),
      openedAt: new Date(r.created_at),
      lastChangedAt: new Date(r.updated_at),
      state: r.state,
      mode: r.mode,
      buyer: r.buyer,
      seller: r.seller,
      cap: r.cap,
      toSeller: r.to_seller,
      toBuyer: r.to_buyer,
      certificates: (r.certificates ?? []).map((c) => ({ ...c, leaf: c.leaf.trim() })),
    })),
  };
}

export const CSV_COLUMNS = [
  "pact_id",
  "opened_at",
  "last_changed_at",
  "state",
  "mode",
  "buyer",
  "seller",
  "cap_usdc",
  "paid_to_seller_usdc",
  "returned_to_buyer_usdc",
  "pact_url",
  "certificate_urls",
  "certificates_anchored",
] as const;

/**
 * RFC 4180 CSV. A cell that a spreadsheet would run as a formula (starting with = + - @, or a tab or
 * carriage return) is prefixed with an apostrophe: the values here come from the chain and from seller
 * registrations, which is input Studio does not control.
 */
export function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function toCsv(statement: Statement, origin: string): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of statement.rows) {
    lines.push(
      [
        r.pactId,
        r.openedAt.toISOString(),
        r.lastChangedAt.toISOString(),
        r.state,
        r.mode,
        r.buyer,
        r.seller,
        r.cap,
        r.toSeller,
        r.toBuyer,
        `${origin}/pact/${r.pactId}`,
        r.certificates.map((c) => `${origin}/verify?id=${c.leaf}`).join(" "),
        r.certificates.length === 0 ? "" : `${r.certificates.filter((c) => c.anchored).length} of ${r.certificates.length}`,
      ]
        .map(csvCell)
        .join(","),
    );
  }
  // CRLF line ends, as the RFC and spreadsheets expect.
  return lines.join("\r\n") + "\r\n";
}

export function toJson(statement: Statement, origin: string) {
  return {
    account: statement.account,
    agents: statement.agents,
    truncated: statement.truncated,
    pacts: statement.rows.map((r) => ({
      pactId: r.pactId,
      openedAt: r.openedAt.toISOString(),
      lastChangedAt: r.lastChangedAt.toISOString(),
      state: r.state,
      mode: r.mode,
      buyer: r.buyer,
      seller: r.seller,
      capUsdc: r.cap,
      paidToSellerUsdc: r.toSeller,
      returnedToBuyerUsdc: r.toBuyer,
      pactUrl: `${origin}/pact/${r.pactId}`,
      certificates: r.certificates.map((c) => ({ transition: c.transition, status: c.anchored ? "anchored" : "pending", url: `${origin}/verify?id=${c.leaf}` })),
    })),
  };
}
