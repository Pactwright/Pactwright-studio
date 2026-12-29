/**
 * Principal view queries. ROADMAP P7-11, P7-24.
 *
 * An account appears because it has bought something, or because agents are registered to it. A buyer with no
 * registered principal is shown as its own account, so real spending is visible without anyone signing up.
 */
import { db } from "@/lib/db";
import type { Mode, PactState } from "@/lib/types";

/** How many accounts the chooser offers: those that have paid a seller first, then by most recent purchase. */
export const PRINCIPAL_LIMIT = 50;
export const OPEN_PACT_LIMIT = 100;

export interface AgentSpend {
  address: string;
  label: string | null;
  pacts: number;
  /** Decimal USDC strings, exact. */
  in_escrow: string;
  to_seller: string;
  to_buyer: string;
}

export interface BudgetInfo {
  id: number;
  agent: string;
  amount: string;
  asset: string;
  status: string;
  gate: string;
}

export interface LivePactInfo {
  pact_id: string;
  seller: string;
  cap: string;
  state: PactState;
  mode: Mode;
}

export interface PrincipalDashboardData {
  principal: string;
  allPrincipals: string[];
  /** The address asked for, when Studio knows no such account and another is shown instead. */
  unknownPrincipal?: string;
  /** Every account that spends for this principal, itself included when it buys directly. */
  agents: AgentSpend[];
  budgets: BudgetInfo[];
  livePacts: LivePactInfo[];
  metrics: { pacts: number; openPacts: number; inEscrow: string; paidToSellers: string; returned: string };
}

export async function getPrincipalDashboardData(principalAddress?: string): Promise<PrincipalDashboardData | null> {
  const pool = db();

  // The requested account sorts first, so the limit can never hide it. With none requested, the page opens on
  // an account that has paid a seller: the newest purchase is often still in escrow and shows only zeros.
  const principals = await pool.query<{ principal: string }>(
    `SELECT principal
       FROM (SELECT coalesce(a.principal, p.buyer) AS principal, p.last_buy, p.paid
               FROM agents a
               FULL JOIN (SELECT buyer, max(created_at) AS last_buy, sum(to_seller) > 0 AS paid FROM pacts GROUP BY buyer) p ON p.buyer = a.address) x
      GROUP BY principal
      ORDER BY principal IS NOT DISTINCT FROM $1 DESC, coalesce(bool_or(paid), false) DESC, max(last_buy) DESC NULLS LAST, principal
      LIMIT $2`,
    [principalAddress ?? null, PRINCIPAL_LIMIT],
  );
  const principal = principals.rows[0]?.principal;
  if (!principal) return null;

  const registered = await pool.query<{ address: string; label: string | null }>(
    "SELECT address, label FROM agents WHERE principal = $1 ORDER BY created_at ASC",
    [principal],
  );
  const labels = new Map(registered.rows.map((a) => [a.address, a.label]));
  const buyers = [...new Set([principal, ...labels.keys()])];

  const [spend, totals, budgets, live] = await Promise.all([
    pool.query<Omit<AgentSpend, "label">>(
      `SELECT buyer AS address, count(*)::int AS pacts,
              coalesce(sum(cap) FILTER (WHERE mode = 'escrow' AND state IN ('funded', 'allowed', 'denied')), 0)::text AS in_escrow,
              sum(to_seller)::text AS to_seller, sum(to_buyer)::text AS to_buyer
         FROM pacts
        WHERE buyer = ANY($1)
        GROUP BY buyer
        ORDER BY count(*) DESC, buyer`,
      [buyers],
    ),
    pool.query<{ pacts: number; open: number; in_escrow: string; to_seller: string; to_buyer: string }>(
      `SELECT count(*)::int AS pacts,
              count(*) FILTER (WHERE state IN ('funded', 'allowed', 'denied'))::int AS open,
              coalesce(sum(cap) FILTER (WHERE mode = 'escrow' AND state IN ('funded', 'allowed', 'denied')), 0)::text AS in_escrow,
              coalesce(sum(to_seller), 0)::text AS to_seller, coalesce(sum(to_buyer), 0)::text AS to_buyer
         FROM pacts
        WHERE buyer = ANY($1)`,
      [buyers],
    ),
    pool.query<BudgetInfo>("SELECT id, agent, amount, asset, status, gate FROM budgets WHERE agent = ANY($1) ORDER BY id", [buyers]),
    pool.query<LivePactInfo>(
      `SELECT pact_id, seller, cap, state, mode
         FROM pacts
        WHERE buyer = ANY($1) AND state IN ('funded', 'allowed', 'denied')
        ORDER BY created_at DESC, pact_id DESC
        LIMIT $2`,
      [buyers, OPEN_PACT_LIMIT],
    ),
  ]);

  const spent = new Map(spend.rows.map((r) => [r.address, r]));
  const idle = [...labels.keys()].filter((a) => !spent.has(a));
  const t = totals.rows[0];
  return {
    principal,
    allPrincipals: principals.rows.map((r) => r.principal),
    ...(principalAddress && principalAddress !== principal ? { unknownPrincipal: principalAddress } : {}),
    agents: [
      ...spend.rows.map((r) => ({ ...r, label: labels.get(r.address) ?? null })),
      ...idle.map((address) => ({ address, label: labels.get(address) ?? null, pacts: 0, in_escrow: "0", to_seller: "0", to_buyer: "0" })),
    ],
    budgets: budgets.rows,
    livePacts: live.rows,
    metrics: {
      pacts: t?.pacts ?? 0,
      openPacts: t?.open ?? 0,
      inEscrow: t?.in_escrow ?? "0",
      paidToSellers: t?.to_seller ?? "0",
      returned: t?.to_buyer ?? "0",
    },
  };
}
