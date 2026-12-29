/**
 * Merchant dashboard queries and metrics. ROADMAP P7-10, P7-24.
 *
 * Everything here comes from pacts Studio has indexed. A seller appears because it has sold something or
 * because it registered; registration only adds a name. Totals are `readStats`, so this page and the public
 * seller record can never disagree about the same account.
 */
import { db } from "@/lib/db";
import { readStats, type Stats } from "@/lib/stats";
import type { Mode } from "@/lib/types";

/** How many sellers the chooser offers: those that have been paid first, then by most recent sale. */
export const SELLER_LIMIT = 50;
export const RESOURCE_LIMIT = 100;

export interface SellerInfo {
  address: string;
  /** Null for a seller that has sold but never registered. */
  name: string | null;
}

export interface ResourceInfo {
  /** Empty for escrow pacts: the contract does not record what was bought. */
  resource_url: string;
  mode: Mode;
  pacts: number;
  /** Decimal USDC strings, exact. */
  to_seller: string;
  to_buyer: string;
}

export interface MerchantDashboardData {
  seller: SellerInfo;
  allSellers: SellerInfo[];
  /** The address asked for, when Studio knows no such seller and another is shown instead. */
  unknownSeller?: string;
  stats: Stats;
  resources: ResourceInfo[];
}

export async function getMerchantDashboardData(sellerAddress?: string): Promise<MerchantDashboardData | null> {
  const pool = db();

  // The requested seller sorts first, so the limit can never hide it. With none requested, the page opens on
  // a seller that has been paid: the newest sale is often still in escrow and shows only zeros.
  const sellers = await pool.query<SellerInfo>(
    `SELECT coalesce(s.address, p.seller) AS address, s.name
       FROM sellers s
       FULL JOIN (SELECT seller, max(created_at) AS last_sale, sum(to_seller) > 0 AS paid FROM pacts GROUP BY seller) p ON p.seller = s.address
      ORDER BY coalesce(s.address, p.seller) IS NOT DISTINCT FROM $1 DESC, coalesce(p.paid, false) DESC, p.last_sale DESC NULLS LAST, 1
      LIMIT $2`,
    [sellerAddress ?? null, SELLER_LIMIT],
  );
  const seller = sellers.rows[0];
  if (!seller) return null;

  const [stats, resources] = await Promise.all([
    readStats(seller.address),
    pool.query<ResourceInfo>(
      `SELECT resource_url, mode, count(*)::int AS pacts, sum(to_seller)::text AS to_seller, sum(to_buyer)::text AS to_buyer
         FROM pacts
        WHERE seller = $1
        GROUP BY resource_url, mode
        ORDER BY count(*) DESC, resource_url
        LIMIT $2`,
      [seller.address, RESOURCE_LIMIT],
    ),
  ]);

  return {
    seller,
    allSellers: sellers.rows,
    ...(sellerAddress && sellerAddress !== seller.address ? { unknownSeller: sellerAddress } : {}),
    stats,
    resources: resources.rows,
  };
}
