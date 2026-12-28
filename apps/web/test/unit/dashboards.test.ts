import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock the db module
vi.mock("@/lib/db", () => {
  return {
    db: vi.fn(),
  };
});

import { db } from "@/lib/db";
import { getMerchantDashboardData } from "../../lib/merchant";
import { getPrincipalDashboardData } from "../../lib/principal";

describe("Merchant Dashboard (ROADMAP P7-10)", () => {
  const mockQuery = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db).mockReturnValue({
      query: mockQuery,
    } as unknown as ReturnType<typeof db>);
  });

  const SELLER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

  /** Answers each query by what it reads, so the test does not depend on the order they are sent in. */
  function answer(sellers: { address: string; name: string | null }[]) {
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FROM sellers")) return { rows: sellers };
      if (sql.includes("GROUP BY resource_url")) return { rows: [{ resource_url: "", mode: "escrow", pacts: 4, to_seller: "15.0000000", to_buyer: "2.5000000" }] };
      if (sql.includes("GROUP BY p.mode, p.state")) {
        return {
          rows: [
            { mode: "escrow", state: "settled", pacts: 2, cap: "15.0000000", to_seller: "15.0000000", to_buyer: "0.0000000" },
            { mode: "escrow", state: "released", pacts: 1, cap: "2.5000000", to_seller: "0.0000000", to_buyer: "2.5000000" },
            { mode: "escrow", state: "denied", pacts: 1, cap: "5.0000000", to_seller: "0.0000000", to_buyer: "0.0000000" },
          ],
        };
      }
      if (sql.includes("AS allowed")) return { rows: [{ total: 3, allowed: 2 }] };
      return { rows: [] };
    });
  }

  it("shows a seller that sold but never registered, with totals from its pacts", async () => {
    answer([{ address: SELLER, name: null }]);
    const data = await getMerchantDashboardData();
    expect(data?.seller).toEqual({ address: SELLER, name: null });
    expect(data?.stats.totals).toMatchObject({ pacts: 4, closed: 3, paidToSellers: "15.0000000", fullyReturned: 1 });
    expect(data?.stats.verdicts.denied).toBe(1);
    expect(data?.resources).toHaveLength(1);
    expect(data?.unknownSeller).toBeUndefined();
  });

  it("says so when the seller asked for is not known, rather than passing another one off as it", async () => {
    answer([{ address: SELLER, name: "Someone else" }]);
    expect((await getMerchantDashboardData("GASKEDFOR"))?.unknownSeller).toBe("GASKEDFOR");
  });
});

describe("Principal View (ROADMAP P7-11)", () => {
  const mockQuery = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(db).mockReturnValue({
      query: mockQuery,
    } as unknown as ReturnType<typeof db>);
  });

  it("shows a buyer with no registered agents as its own account, with what it spent", async () => {
    const buyer = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVWGS";
    const open = { pact_id: "2".repeat(64), seller: "GSELLER", cap: "5.0000000", state: "funded", mode: "escrow" };
    mockQuery.mockImplementation(async (sql: string) => {
      if (sql.includes("FULL JOIN")) return { rows: [{ principal: buyer }] };
      if (sql.includes("GROUP BY buyer")) return { rows: [{ address: buyer, pacts: 3, in_escrow: "5.0000000", to_seller: "10.0000000", to_buyer: "2.0000000" }] };
      if (sql.includes("AS open")) return { rows: [{ pacts: 3, open: 1, in_escrow: "5.0000000", to_seller: "10.0000000", to_buyer: "2.0000000" }] };
      if (sql.includes("ORDER BY created_at DESC, pact_id")) return { rows: [open] };
      return { rows: [] };
    });

    const data = await getPrincipalDashboardData();
    expect(data?.principal).toBe(buyer);
    expect(data?.agents).toEqual([{ address: buyer, label: null, pacts: 3, in_escrow: "5.0000000", to_seller: "10.0000000", to_buyer: "2.0000000" }]);
    expect(data?.metrics).toEqual({ pacts: 3, openPacts: 1, inEscrow: "5.0000000", paidToSellers: "10.0000000", returned: "2.0000000" });
    expect(data?.budgets).toEqual([]);
    expect(data?.livePacts).toEqual([open]);
  });

  it("distinguishes empty state from database errors (#56)", async () => {
    // 1. Empty state: returns null when 0 sellers or principals found
    mockQuery.mockResolvedValueOnce({ rows: [] });
    const emptyMerchant = await getMerchantDashboardData();
    expect(emptyMerchant).toBeNull();

    mockQuery.mockResolvedValueOnce({ rows: [] });
    const emptyPrincipal = await getPrincipalDashboardData();
    expect(emptyPrincipal).toBeNull();

    // 2. Error state: bubbles error up instead of returning null
    mockQuery.mockRejectedValueOnce(new Error("Connection refused"));
    await expect(getMerchantDashboardData()).rejects.toThrow("Connection refused");

    mockQuery.mockRejectedValueOnce(new Error("Database pool exhausted"));
    await expect(getPrincipalDashboardData()).rejects.toThrow("Database pool exhausted");
  });
});
