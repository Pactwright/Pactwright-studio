/**
 * ADR-021: every way the chain or the sponsor can answer is a distinct value, and nothing that failed
 * simulation is ever sent. Error numbers are the contract's (`errors.rs`): 3 PactNotFound, 4 InvalidState,
 * 10 NotReleasable — the strings below are what testnet's RPC actually returned on 2026-11-30.
 */
import { describe, expect, it, vi } from "vitest";
import { xdr } from "@stellar/stellar-sdk";
import {
  checkRelease,
  classifySimulationError,
  sponsorConfig,
  submitThroughSponsor,
  tryChainConfig,
  withTimeout,
  type BuildRelease,
} from "@/lib/release-chain";
import type { ChainConfig } from "@/lib/chain";

const CONFIG: ChainConfig = {
  rpcUrl: "https://rpc.example",
  networkPassphrase: "Test SDF Network ; September 2015",
  pactContractId: "CPACT",
  receiptAnchorId: "CANCHOR",
  refundVaultIds: [],
};
const ID = "a8".repeat(32);
const SPONSOR = { url: "https://facilitator.example", apiKey: "k".repeat(32), network: "stellar:testnet" as const };

/** Soroban transaction data with `n` archived entries marked for restore, as protocol 23+ simulations return. */
function txData(restores: number) {
  const archived = Array.from({ length: restores }, (_, i) => i);
  return {
    build: () =>
      ({
        ext: () => ({ switch: () => (restores > 0 ? 1 : 0), value: () => ({ archivedSorobanEntries: () => archived }) }),
      }) as unknown as xdr.SorobanTransactionData,
  };
}

const ok = (restores = 0): BuildRelease =>
  vi.fn(async () => ({
    simulation: { minResourceFee: "118340012", transactionData: txData(restores) },
    built: { toXDR: () => "AAAA-release-xdr" },
  }));

describe("classifySimulationError", () => {
  it.each([
    ["HostError: Error(Contract, #3)", { kind: "unknown-pact" }],
    ["HostError: Error(Contract, #4)", { kind: "closed-on-chain" }],
    ["HostError: Error(Contract, #10)", { kind: "not-releasable" }],
    ["HostError: Error(Contract, #15)", { kind: "rejected", code: 15 }],
  ])("%s", (message, expected) => {
    expect(classifySimulationError(message)).toEqual(expected);
  });

  it("treats a failure with no contract error as unreachable, keeping the reason", () => {
    expect(classifySimulationError("socket hang up")).toEqual({ kind: "unreachable", reason: "simulation failed: socket hang up" });
  });
});

describe("checkRelease", () => {
  it("returns the transaction, the fee and how many archived entries it restores", async () => {
    const build = ok(3);
    expect(await checkRelease(CONFIG, ID, build)).toEqual({
      kind: "releasable",
      resourceFeeStroops: "118340012",
      restores: 3,
      transaction: "AAAA-release-xdr",
    });
    expect(build).toHaveBeenCalledWith({ contractId: "CPACT", pactId: ID, networkPassphrase: CONFIG.networkPassphrase, rpcUrl: "https://rpc.example" });
  });

  it("counts no restores when the contract is live", async () => {
    expect(await checkRelease(CONFIG, ID, ok(0))).toMatchObject({ kind: "releasable", restores: 0 });
  });

  it("maps a returned simulation error to its meaning", async () => {
    const build: BuildRelease = async () => ({ simulation: { error: "HostError: Error(Contract, #4)" } });
    expect(await checkRelease(CONFIG, ID, build)).toEqual({ kind: "closed-on-chain" });
  });

  it("maps a thrown contract error the same way, for SDKs that throw instead", async () => {
    const build: BuildRelease = async () => {
      throw new Error("simulation failed: HostError: Error(Contract, #10)");
    };
    expect(await checkRelease(CONFIG, ID, build)).toEqual({ kind: "not-releasable" });
  });

  it("is unreachable when the RPC fails, returns no simulation, or cannot assemble the call", async () => {
    const down: BuildRelease = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await checkRelease(CONFIG, ID, down)).toEqual({ kind: "unreachable", reason: "ECONNREFUSED" });
    expect(await checkRelease(CONFIG, ID, async () => ({}))).toMatchObject({ kind: "unreachable" });
    expect(await checkRelease(CONFIG, ID, async () => ({ simulation: { minResourceFee: "1" } }))).toMatchObject({ kind: "unreachable" });
  });
});

describe("withTimeout", () => {
  it("gives up with a sentence naming what was slow", async () => {
    vi.useFakeTimers();
    const pending = withTimeout(new Promise(() => {}), 6_000, "Stellar RPC");
    vi.advanceTimersByTime(6_000);
    await expect(pending).rejects.toThrow("Stellar RPC did not answer within 6 s");
    vi.useRealTimers();
  });
});

describe("sponsorConfig and tryChainConfig", () => {
  it("has no sponsor unless both the URL and the key are set", () => {
    expect(sponsorConfig({ FACILITATOR_URL: "https://f.example" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(sponsorConfig({ FACILITATOR_API_KEY: "k" } as unknown as NodeJS.ProcessEnv)).toBeNull();
    expect(sponsorConfig({ FACILITATOR_URL: "https://f.example//", FACILITATOR_API_KEY: " k ", STELLAR_NETWORK: "pubnet" } as unknown as NodeJS.ProcessEnv)).toEqual({
      url: "https://f.example",
      apiKey: "k",
      network: "stellar:pubnet",
    });
  });

  it("reports a missing chain configuration instead of throwing", () => {
    const result = tryChainConfig({} as NodeJS.ProcessEnv);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain("PACT_CONTRACT_ID");
  });
});

describe("submitThroughSponsor", () => {
  const answer = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers }));

  it("sends nothing without a sponsor", async () => {
    const fetchImpl = vi.fn();
    expect(await submitThroughSponsor(null, "XDR", fetchImpl as never)).toEqual({ kind: "no-sponsor" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("posts the network and transaction with the API key, and returns the hash", async () => {
    const fetchImpl = answer(200, { success: true, transaction: "f".repeat(64), feeStroops: 120000 });
    expect(await submitThroughSponsor(SPONSOR, "XDR", fetchImpl as never)).toEqual({ kind: "submitted", txHash: "f".repeat(64), feeStroops: 120000 });
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://facilitator.example/pact/submit");
    expect(init.headers).toMatchObject({ Authorization: `Bearer ${SPONSOR.apiKey}` });
    expect(JSON.parse(String(init.body))).toEqual({ network: "stellar:testnet", transaction: "XDR" });
  });

  it("passes on the sponsor's refusal and its Retry-After", async () => {
    const fetchImpl = answer(429, { success: false, errorReason: "daily_fee_ceiling" }, { "retry-after": "3600" });
    expect(await submitThroughSponsor(SPONSOR, "XDR", fetchImpl as never)).toEqual({
      kind: "refused",
      status: 429,
      reason: "daily_fee_ceiling",
      retryAfterSeconds: 3600,
    });
  });

  it("treats a 200 that is not a success as a refusal, not a submission", async () => {
    const fetchImpl = answer(200, { success: false });
    expect(await submitThroughSponsor(SPONSOR, "XDR", fetchImpl as never)).toMatchObject({ kind: "refused", reason: "HTTP 200" });
  });

  it("is unreachable for a body that is not JSON, or no answer at all", async () => {
    expect(await submitThroughSponsor(SPONSOR, "XDR", answer(502, "<html>Bad gateway</html>") as never)).toMatchObject({ kind: "unreachable" });
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    expect(await submitThroughSponsor(SPONSOR, "XDR", down as never)).toEqual({ kind: "unreachable", reason: "fetch failed" });
  });
});

describe("currentLedger", () => {
  // `server()` builds the SDK's client; standing in for it is the only way to stall an RPC on demand.
  it("retries a stalled read once, then answers from the second attempt and caches it", async () => {
    vi.resetModules();
    const getLatestLedger = vi
      .fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValue({ sequence: 6_006_240, closeTime: "1796054845" });
    const getLedgers = vi.fn(async () => ({ ledgers: [{ sequence: 6_005_520, ledgerCloseTime: "1796051245" }] }));
    vi.doMock("@/lib/chain", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/chain")>()),
      server: () => ({ getLatestLedger, getLedgers }),
    }));
    const fresh = await import("@/lib/release-chain");

    vi.useFakeTimers();
    const pending = fresh.currentLedger({ rpcUrl: "https://rpc.example" }, 1_000);
    await vi.advanceTimersByTimeAsync(fresh.CHAIN_TIMEOUT_MS / 2);
    const result = await pending;
    vi.useRealTimers();

    expect(result).toEqual({ ok: true, ledger: { sequence: 6_006_240, secondsPerLedger: 5, measured: true } });
    expect(getLatestLedger).toHaveBeenCalledTimes(2);

    await fresh.currentLedger({ rpcUrl: "https://rpc.example" }, 5_000);
    expect(getLatestLedger).toHaveBeenCalledTimes(2);
    vi.doUnmock("@/lib/chain");
  });

  it("gives the reason after both attempts fail, and falls back to the nominal rate when getLedgers is refused", async () => {
    vi.resetModules();
    const getLatestLedger = vi.fn().mockRejectedValue(new Error("ECONNREFUSED"));
    vi.doMock("@/lib/chain", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/chain")>()),
      server: () => ({ getLatestLedger, getLedgers: vi.fn().mockRejectedValue(new Error("method not found")) }),
    }));
    const fresh = await import("@/lib/release-chain");

    expect(await fresh.currentLedger({ rpcUrl: "https://rpc.example" }, 1_000)).toEqual({ ok: false, reason: "ECONNREFUSED" });
    expect(getLatestLedger).toHaveBeenCalledTimes(2);

    getLatestLedger.mockResolvedValue({ sequence: 100, closeTime: "1796054845" });
    expect(await fresh.currentLedger({ rpcUrl: "https://rpc.example" }, 2_000)).toEqual({
      ok: true,
      ledger: { sequence: 100, secondsPerLedger: 5, measured: false },
    });
    vi.doUnmock("@/lib/chain");
  });
});
