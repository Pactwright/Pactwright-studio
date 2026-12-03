/** S-30: what a canary run must look like before a public page shows it. */
import { describe, expect, it } from "vitest";
import { parseCanaryRun } from "@/lib/canary";

const ok = {
  ok: true,
  pactId: "AB".repeat(32),
  paymentTx: "cd".repeat(32),
  verdict: "ALLOW",
  envelopeRef: "verdict-v1 sha256=" + "ee".repeat(32) + " @https://verifier",
  swept: true,
  durationMs: 1000,
  startedAt: "2026-12-03T12:00:00.000Z",
};

describe("parseCanaryRun", () => {
  it("keeps what the page shows, lower-cased, and the envelope's hash only", () => {
    const r = parseCanaryRun(ok);
    expect(r).toEqual({
      run: expect.objectContaining({ ok: true, pactId: "ab".repeat(32), envelopeSha256: "ee".repeat(32), failedAt: null, swept: true }),
    });
  });

  it("refuses a run that contradicts itself", () => {
    const problems = (r: unknown) => ("problems" in (r as object) ? (r as { problems: string[] }).problems : []);
    expect(problems(parseCanaryRun({ ...ok, failedAt: "buy" }))).toContain("a run that failed at a step is not ok");
    expect(problems(parseCanaryRun({ ...ok, ok: false }))).toContain("a failed run names the step it failed at");
    expect(problems(parseCanaryRun({ ...ok, verdict: "DENY" }))).toContain("an ok run has a pact id and an ALLOW verdict");
  });

  it("refuses anything a page could be made to show that it should not", () => {
    const r = parseCanaryRun({ ...ok, pactId: "<script>", paymentTx: 5, failedAt: "anything", durationMs: -1, startedAt: "yesterday", envelopeRef: "none" });
    expect("problems" in r && r.problems).toEqual(
      expect.arrayContaining([
        "pactId must be 64 hexadecimal characters",
        "paymentTx must be 64 hexadecimal characters",
        "failedAt must be one of offer, buy, receipt, evidence, verdict, sweep",
        "durationMs must be a whole number of milliseconds, under an hour",
        "startedAt must be an ISO date",
        "envelopeRef has no sha256",
      ]),
    );
  });

  it("accepts a failed run with what it got, and caps a long error", () => {
    const r = parseCanaryRun({ ok: false, failedAt: "buy", error: "x".repeat(1000), durationMs: 5, startedAt: "2026-12-03T12:00:00Z" });
    expect("run" in r && r.run).toMatchObject({ ok: false, failedAt: "buy", pactId: null });
    expect("run" in r && r.run.error!.length).toBe(300);
  });
});
