/**
 * The seller doctor fetches URLs a visitor types, so two things are pinned. First, it cannot be aimed at
 * Studio's own network: private, loopback, link-local and metadata addresses are refused, including when a
 * public-looking name resolves to one. Second, every finding is a sentence a seller can act on, checked
 * against the 402 a real seller server writes (captured from a scaffolded project on 2026-11-30).
 */
import { describe, expect, it, vi } from "vitest";
import { diagnose, REFUSALS, type Diagnosis } from "@/lib/doctor";
import { isPublicAddress, parseTarget, safeGet, type SafeFetchResult } from "@/lib/safe-fetch";

const SELLER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const PACT = "CDUXJJUNYFILEYHE3LITANJEKCDFERNAABOSG75OWATFVM776BCMFEV6";
const VAULT = "CA77XYHJAHRA6MRQVLN276RDWI6UU6X5GEV6ED24AXJAFEBYQVZ236SR";
const VERIFIER_HEX = "4efdaeb6c34ef1babbc844909afe576b288a36a2afe43a8bf6fcff82c9ffe4ff";
const ROUTE = "https://seller.example/translate?to=pt";
const EXPECT = { network: "stellar:testnet", pactContractId: PACT, tokenId: USDC };

/** The 402 a scaffolded exact-refund seller answers with, with a refund vault set. */
function terms(over: Record<string, unknown> = {}, pactOver: Record<string, unknown> = {}) {
  return {
    x402Version: 2,
    error: "payment required",
    accepts: [
      {
        scheme: "exact",
        network: "stellar:testnet",
        asset: USDC,
        amount: "2500000",
        payTo: SELLER,
        maxTimeoutSeconds: 60,
        extra: {
          areFeesSponsored: true,
          pactwright: {
            version: 2,
            mode: "exact-refund",
            condition: { kind: "document.translation", lang: "pt", minPages: 1 },
            deliveryKey: "82".repeat(32),
            verifier: VERIFIER_HEX,
            verifierUrl: "https://verifier.example",
            verify: { minAmount: "0.10" },
            refundVault: VAULT,
            refundWindowLedgers: 17280,
            ...pactOver,
          },
        },
        ...over,
      },
    ],
  };
}

const ok = (status: number, body: unknown, headers: Record<string, string> = {}): SafeFetchResult => ({
  ok: true,
  status,
  headers,
  body: typeof body === "string" ? body : JSON.stringify(body),
  truncated: false,
});
const verifierHealth = (hex = VERIFIER_HEX) => ok(200, { ok: true, verifierHex: hex });

function fetcher(route: SafeFetchResult, verifier: SafeFetchResult = verifierHealth()) {
  return vi.fn(async (url: string) => (url.endsWith("/health") ? verifier : route));
}
const levels = (d: Diagnosis) => (d.kind === "report" ? Object.fromEntries(d.findings.map((f) => [f.id, f.level])) : {});

describe("which addresses the doctor will fetch", () => {
  it.each([
    ["127.0.0.1", false],
    ["10.1.2.3", false],
    ["172.20.0.1", false],
    ["192.168.1.1", false],
    ["169.254.169.254", false],
    ["100.64.0.1", false],
    ["0.0.0.0", false],
    ["224.0.0.1", false],
    ["::1", false],
    ["fd00::1", false],
    ["fe80::1", false],
    ["::ffff:127.0.0.1", false],
    ["::ffff:7f00:1", false],
    ["64:ff9b::a00:1", false],
    ["8.8.8.8", true],
    ["2606:4700::1111", true],
  ])("%s public: %s", (address, expected) => {
    expect(isPublicAddress(address)).toBe(expected);
  });

  it.each([
    ["not a url", "not-a-url"],
    ["http://seller.example/x", "not-https"],
    ["https://seller.example:8443/x", "port"],
    ["https://user:pass@seller.example/x", "credentials"],
    ["https://127.0.0.1/x", "private-address"],
    ["https://[::1]/x", "private-address"],
    ["https://localhost/x", "private-address"],
    ["https://metadata.google.internal/x", "private-address"],
  ])("refuses %s before any network call", (url, reason) => {
    expect(parseTarget(url)).toEqual({ ok: false, reason });
  });

  it("refuses a public name that resolves to a private address, and never connects", async () => {
    const request = vi.fn();
    const result = await safeGet("https://looks-public.example/x", { resolve: async () => [{ address: "169.254.169.254", family: 4 }], request });
    expect(result).toEqual({ ok: false, reason: "private-address" });
    expect(request).not.toHaveBeenCalled();
  });

  it("refuses when any one of several answers is private", async () => {
    const request = vi.fn();
    const result = await safeGet("https://split.example/x", {
      resolve: async () => [
        { address: "93.184.216.34", family: 4 },
        { address: "10.0.0.5", family: 4 },
      ],
      request,
    });
    expect(result).toEqual({ ok: false, reason: "private-address" });
    expect(request).not.toHaveBeenCalled();
  });

  it("connects to the address it checked, not to whatever the name resolves to later", async () => {
    const request = vi.fn(async (_url: URL, _target: { address: string; family: number }) => ok(402, "{}"));
    await safeGet("https://pinned.example/x", { resolve: async () => [{ address: "93.184.216.34", family: 4 }], request: request as never });
    expect(request.mock.calls[0]![1]).toEqual({ address: "93.184.216.34", family: 4 });
  });

  it("says a name that does not resolve does not resolve", async () => {
    expect(await safeGet("https://nowhere.example/x", { resolve: async () => Promise.reject(new Error("ENOTFOUND")) })).toEqual({ ok: false, reason: "unresolvable" });
  });

  it("has a sentence for every refusal", () => {
    for (const reason of Object.keys(REFUSALS)) expect(REFUSALS[reason as keyof typeof REFUSALS].length).toBeGreaterThan(30);
  });
});

describe("diagnose", () => {
  it("passes a well-configured exact-refund seller, and says what it could not check", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(402, terms())), EXPECT);
    expect(d.kind).toBe("report");
    if (d.kind !== "report") return;
    expect(d.counts.fail).toBe(0);
    expect(levels(d)).toMatchObject({ status: "pass", requirements: "pass", mode: "pass", payto: "pass", amount: "pass", network: "pass", asset: "pass", condition: "pass", "delivery-key": "pass", verifier: "pass", vault: "pass", trustline: "skip" });
    expect(d.findings.find((f) => f.id === "amount")!.detail).toBe("0.25 USDC a call.");
  });

  it("reads the terms from the PAYMENT-REQUIRED header when the body is not JSON", async () => {
    const header = Buffer.from(JSON.stringify(terms())).toString("base64");
    const d = await diagnose(ROUTE, fetcher(ok(402, "Payment required", { "payment-required": header })), EXPECT);
    expect(levels(d).requirements).toBe("pass");
  });

  it("an unpaid request that is served is the first thing to fix, and nothing else is guessed", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(200, { translated: "Olá" })), EXPECT);
    expect(d.kind === "report" && d.findings).toEqual([expect.objectContaining({ id: "status", level: "fail", title: "Serves without payment" })]);
  });

  it.each([
    [404, "There is no route at this address."],
    [500, "The server failed while answering."],
    [301, "Studio does not follow redirects"],
  ])("explains a %s", async (status, words) => {
    const d = await diagnose(ROUTE, fetcher(ok(status, "", status === 301 ? { location: "https://elsewhere.example" } : {})), EXPECT);
    expect(d.kind === "report" && d.findings[0]!.detail).toContain(words);
  });

  it("a 402 without x402 terms, or plain x402 without pact terms, are each named", async () => {
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, "pay me")), EXPECT)).requirements).toBe("fail");
    const plain = terms();
    delete (plain.accepts[0]!.extra as Record<string, unknown>).pactwright;
    const d = await diagnose(ROUTE, fetcher(ok(402, plain)), EXPECT);
    expect(d.kind === "report" && d.findings.at(-1)).toMatchObject({ id: "pact", level: "fail", title: "No pact terms" });
  });

  it("catches a verifier whose key is not the one in the terms", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(402, terms()), verifierHealth("00".repeat(32))), EXPECT);
    expect(d.kind === "report" && d.findings.find((f) => f.id === "verifier")).toMatchObject({ level: "fail", title: "Verifier key does not match" });
  });

  it("warns, not fails, when the verifier cannot be reached", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(402, terms()), { ok: false, reason: "timeout" }), EXPECT);
    expect(levels(d).verifier).toBe("warn");
  });

  it("an exact-refund seller with no refund vault is told the buyer has nothing to claim from", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(402, terms({}, { refundVault: undefined }))), EXPECT);
    expect(d.kind === "report" && d.findings.find((f) => f.id === "vault")).toMatchObject({ level: "fail", title: "No refund vault" });
  });

  it("escrow: checks the scheme, the contract and the silence policy", async () => {
    const escrow = terms({ scheme: "pact" }, { mode: "escrow", pactContract: PACT, silence: "refund", refundVault: undefined });
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, escrow)), EXPECT))).toMatchObject({ mode: "pass", contract: "pass", silence: "pass" });

    const mismatched = terms({ scheme: "exact" }, { mode: "escrow", pactContract: PACT, silence: "refund" });
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, mismatched)), EXPECT)).mode).toBe("fail");

    const otherContract = terms({ scheme: "pact" }, { mode: "escrow", pactContract: VAULT, silence: undefined });
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, otherContract)), EXPECT))).toMatchObject({ contract: "warn", silence: "warn" });
  });

  it("an escrow pact in a token the contract does not accept is a failure: the contract would refuse to open it", async () => {
    const escrow = terms({ scheme: "pact", asset: VAULT }, { mode: "escrow", pactContract: PACT, silence: "refund" });
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, escrow)), EXPECT)).asset).toBe("fail");
  });

  it("flags a wrong network, a bad seller account, a zero price and a missing condition and key", async () => {
    const bad = terms({ network: "stellar:pubnet", payTo: "nope", amount: "0" }, { condition: null, deliveryKey: "short", verifier: "short" });
    expect(levels(await diagnose(ROUTE, fetcher(ok(402, bad)), EXPECT))).toMatchObject({ network: "fail", payto: "fail", amount: "fail", condition: "fail", "delivery-key": "fail", verifier: "fail" });
  });

  it("skips, and says it skipped, what this Studio has nothing to compare with", async () => {
    const d = await diagnose(ROUTE, fetcher(ok(402, terms())), {});
    expect(levels(d)).toMatchObject({ network: "skip", asset: "skip" });
  });

  it("returns a refusal, not a report, when the address cannot be fetched", async () => {
    const d = await diagnose("https://127.0.0.1/x", async () => ({ ok: false, reason: "private-address" }), EXPECT);
    expect(d).toEqual({ kind: "refused", reason: "private-address", message: REFUSALS["private-address"] });
  });
});

describe("the pinned connection", () => {
  // The bug this pins: Node calls a custom lookup with `all: true` and wants a list; answering with a single
  // address failed every real connection with ERR_INVALID_IP_ADDRESS.
  it("answers Node's lookup in both forms it asks in, always with the checked address", async () => {
    const https = await import("node:https");
    const captured: { options: unknown; args: unknown[] }[] = [];
    const spy = vi.spyOn(https.default, "request").mockImplementation(((opts: { lookup: (h: string, o: unknown, cb: (...a: unknown[]) => void) => void }) => {
      for (const options of [{ all: true }, {}]) opts.lookup("seller.example", options, (...args: unknown[]) => captured.push({ options, args }));
      return { on: () => undefined, end: () => undefined, destroy: () => undefined } as never;
    }) as never);
    const { requestPinned } = await import("@/lib/safe-fetch");
    void requestPinned(new URL("https://seller.example/x"), { address: "93.184.216.34", family: 4 }, 50, 1024);
    spy.mockRestore();
    expect(captured[0]!.args).toEqual([null, [{ address: "93.184.216.34", family: 4 }]]);
    expect(captured[1]!.args).toEqual([null, "93.184.216.34", 4]);
  });
});
