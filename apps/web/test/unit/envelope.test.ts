/**
 * The verdict viewer. The fixture is a real envelope from the hosted testnet verifier
 * (`/v1/envelopes/6a01ac1b…`, signed 2026-11-03), so the canonical-JSON, hashing and ed25519 code here is
 * tested against bytes Witness's own implementation produced, not against itself.
 *
 * The same envelope is also the real case the page has to get right: the verifier serves it for pact
 * `40725564…`, and it was signed for pact `2bda4ddd…`.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/components/VerdictBrowserCheck", () => ({
  VerdictBrowserCheck: () => createElement("div", { "data-testid": "browser-check" }),
}));

import { VerdictPanel } from "@/components/VerdictPanel";
import { canonicalize, checkEnvelope, checkSignature, computeProofHash, parseEnvelope, publicKeyBytes, type Envelope } from "@/lib/envelope";
import type { PactEventRow } from "@/lib/types";
import { chainVerdict, proves, readVerdictView } from "@/lib/verdict-view";

const REAL = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../fixtures/envelope-testnet-2026-11-03.json"), "utf8")) as Envelope;
const SIGNED_FOR = "2bda4ddd8e8913dc211d38e7f514d4259218f4f5a1f574b04b94718fe822d395";
const SERVED_FOR = "4072556402d709463f7cb888a4a9e03b061d906f0b7ca5c49ebb2eec4e7d5c55";
const ENV = { VERIFIER_URL: "https://verifier.example/" } as unknown as NodeJS.ProcessEnv;

const verdictEvent = (over: Record<string, unknown> = {}): PactEventRow => ({
  id: 2,
  pact_id: SIGNED_FOR,
  stage: "verdict",
  tx_hash: "ab".repeat(32),
  ledger: 5_453_761,
  data: { verdict: 1, amount: "10000000", envelope_hash: REAL.proofHash, ...over },
});
const pact = (pact_id = SIGNED_FOR) => ({ pact_id, condition_hash: REAL.conditionHash });
const serving = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status })) as unknown as typeof fetch;
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, " ");
const panel = async (pactId: string, fetchImpl: typeof fetch | undefined, env = ENV, event = verdictEvent()) => {
  const view = await readVerdictView(pact(pactId), [event], { env, fetchImpl });
  return renderToStaticMarkup(createElement(VerdictPanel, { pactId, view: view! }));
};

describe("envelope checks agree with Witness on a real envelope", () => {
  it("accepts the real signature and proof hash", async () => {
    expect(await checkEnvelope(REAL)).toEqual({ proofHash: true, signature: "valid" });
    expect(await computeProofHash(REAL)).toBe(REAL.proofHash);
  });

  it("rejects a changed decision, changed evidence, and a signature from another key", async () => {
    expect(await checkSignature({ ...REAL, verdict: { ...REAL.verdict, decision: "DENY" } })).toBe("invalid");
    const swapped = { ...REAL, evidence: REAL.evidence.map((e, i) => (i === 0 ? { ...e, sha256: "f".repeat(64) } : e)) };
    expect(await checkEnvelope(swapped)).toEqual({ proofHash: false, signature: "invalid" });
    expect(await checkSignature({ ...REAL, verifier: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5" })).toBe("invalid");
    expect(await checkSignature({ ...REAL, signature: "not base64 !!" })).toBe("invalid");
  });

  it("decodes a G address to its key and refuses a bad checksum", () => {
    const key = publicKeyBytes(REAL.verifier)!;
    expect(Array.from(key, (b) => b.toString(16).padStart(2, "0")).join("")).toBe("4efdaeb6c34ef1babbc844909afe576b288a36a2afe43a8bf6fcff82c9ffe4ff");
    expect(publicKeyBytes(REAL.verifier.slice(0, -1) + "A")).toBeNull();
    expect(publicKeyBytes("nope")).toBeNull();
  });

  it("canonicalizes as RFC 8785: sorted keys, undefined dropped, no whitespace", () => {
    expect(canonicalize({ b: 1, a: [true, null, "x"], c: undefined })).toBe('{"a":[true,null,"x"],"b":1}');
    expect(() => canonicalize({ n: Number.NaN })).toThrow();
  });

  it("says what is wrong with something that is not an envelope", () => {
    expect(parseEnvelope(REAL).ok).toBe(true);
    expect(parseEnvelope("x")).toEqual({ ok: false, reason: "it is not a JSON object" });
    expect(parseEnvelope({ ...REAL, verifier: "" })).toEqual({ ok: false, reason: '"verifier" is missing' });
    expect(parseEnvelope({ ...REAL, proofHash: "abc" })).toMatchObject({ ok: false });
    expect(parseEnvelope({ ...REAL, verdict: { ...REAL.verdict, decision: "MAYBE" } })).toMatchObject({ ok: false });
    expect(parseEnvelope({ ...REAL, criteria: [{ id: "x" }] })).toEqual({ ok: false, reason: "a criterion is malformed" });
  });
});

describe("chainVerdict", () => {
  it("reads the decision, amount and hash from the indexed event", () => {
    expect(chainVerdict([verdictEvent()])).toMatchObject({ decision: "ALLOW", amount: "1.00", envelopeHash: REAL.proofHash, ledger: 5_453_761 });
    expect(chainVerdict([verdictEvent({ verdict: 0, amount: "0" })])).toMatchObject({ decision: "DENY" });
    expect(chainVerdict([verdictEvent({ envelope_hash: "tx_fake" })])!.envelopeHash).toBeNull();
  });

  it("is null when no verdict has been recorded, so the page shows no verdict section", async () => {
    expect(chainVerdict([])).toBeNull();
    expect(await readVerdictView(pact(), [], { env: ENV })).toBeNull();
  });
});

describe("the verdict section", () => {
  it("verified: a sound envelope that is this pact's own", async () => {
    const fetchImpl = serving(REAL);
    const html = await panel(SIGNED_FOR, fetchImpl);
    const words = text(html);
    expect(html).toContain('data-testid="envelope-proven"');
    expect(words).toContain("Verified: the verifier's signed envelope backs this verdict");
    expect(words).toContain("pactwright/document.translation@1");
    expect(words).toContain('detected "pt", required "pt"');
    expect(words).toContain("No, informational");
    expect(words).toContain(REAL.evidence[0].sha256);
    expect(words).toContain("The model is not named in the envelope");
    expect(html).toContain('data-testid="browser-check"');
    expect(vi.mocked(fetchImpl).mock.calls[0][0]).toBe(`https://verifier.example/v1/envelopes/${REAL.proofHash}`);
  });

  it("the real collision: a valid envelope for another pact is not called verified", async () => {
    const html = await panel(SERVED_FOR, serving(REAL));
    const words = text(html);
    expect(html).toContain('data-testid="envelope-not-proven"');
    expect(words).toContain("A valid envelope, but for a different pact");
    expect(words).toContain("does not prove this pact's verdict");
    expect(words).not.toContain("Verified:");
  });

  it("a forged decision fails the signature and disagrees with the chain", async () => {
    const words = text(await panel(SIGNED_FOR, serving({ ...REAL, verdict: { ...REAL.verdict, decision: "DENY" } })));
    expect(words).toContain("The envelope does not hold up");
    expect(words).toContain("The signature does not verify against the named verifier.");
    expect(words).toContain("It says DENY, which is not what the contract recorded.");
  });

  it("no verifier configured: on-chain facts and the hash, and no fetch", async () => {
    const fetchImpl = serving(REAL);
    const html = await panel(SIGNED_FOR, fetchImpl, {} as NodeJS.ProcessEnv);
    expect(html).toContain('data-testid="envelope-no-verifier"');
    expect(text(html)).toContain("The contract recorded ALLOW , with 1.00 USDC owed to the seller at ledger 5,453,761");
    expect(text(html)).toContain(REAL.proofHash);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("404, a failing verifier, a thrown fetch, non-JSON and a non-envelope are five different sentences", async () => {
    expect(await panel(SIGNED_FOR, serving("", 404))).toContain('data-testid="envelope-not-found"');
    expect(await panel(SIGNED_FOR, serving("", 502))).toContain('data-testid="envelope-unreachable"');
    const down = vi.fn(async () => {
      throw new TypeError("fetch failed: 10.0.0.9");
    }) as unknown as typeof fetch;
    const unreachable = await panel(SIGNED_FOR, down);
    expect(unreachable).toContain('data-testid="envelope-unreachable"');
    expect(unreachable).not.toContain("10.0.0.9");
    expect(text(await panel(SIGNED_FOR, serving("<html>")))).toContain("it is not JSON");
    expect(text(await panel(SIGNED_FOR, serving({ hello: "world" })))).toContain('"agreementId" is missing');
  });

  it("a verdict with no usable envelope hash says so and asks nobody", async () => {
    const fetchImpl = serving(REAL);
    const html = await panel(SIGNED_FOR, fetchImpl, ENV, verdictEvent({ envelope_hash: undefined }));
    expect(html).toContain('data-testid="envelope-no-hash"');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("only the fully matching case counts as proof", async () => {
    const ok = await readVerdictView(pact(), [verdictEvent()], { env: ENV, fetchImpl: serving(REAL) });
    expect(proves(ok!.envelope)).toBe(true);
    const otherCondition = await readVerdictView({ pact_id: SIGNED_FOR, condition_hash: "0".repeat(64) }, [verdictEvent()], { env: ENV, fetchImpl: serving(REAL) });
    expect(proves(otherCondition!.envelope)).toBe(false);
    const denied = await readVerdictView(pact(), [verdictEvent({ verdict: 0 })], { env: ENV, fetchImpl: serving(REAL) });
    expect(proves(denied!.envelope)).toBe(false);
  });
});
