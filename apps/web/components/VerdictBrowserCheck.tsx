"use client";

import { useState } from "react";
import type { Envelope } from "@/lib/envelope";

type Result =
  | { state: "idle" }
  | { state: "working" }
  | { state: "done"; proofHash: boolean; signature: "valid" | "invalid" | "unsupported" }
  | { state: "failed" };

/**
 * Re-runs the envelope checks in the visitor's own browser. The page already says what the server found;
 * this is for the reader who would rather not take the server's word. The envelope is the JSON embedded in
 * this page, and nothing is sent anywhere.
 */
export function VerdictBrowserCheck({ envelope, forThisPact }: { envelope: Envelope; forThisPact: boolean }) {
  const [result, setResult] = useState<Result>({ state: "idle" });

  async function run() {
    setResult({ state: "working" });
    try {
      // Loaded on demand: a visitor who never presses the button never downloads the checking code.
      const { checkEnvelope } = await import("@/lib/envelope");
      const checks = await checkEnvelope(envelope);
      setResult({ state: "done", ...checks });
    } catch {
      setResult({ state: "failed" });
    }
  }

  return (
    <div className="browser-check" data-testid="browser-check">
      <p className="actions">
        <button type="button" className="cta cta--secondary" onClick={run} disabled={result.state === "working"}>
          {result.state === "working" ? "Checking…" : result.state === "idle" ? "Check it in this browser" : "Check again"}
        </button>
      </p>
      <p className="prose" role="status" aria-live="polite" data-testid="browser-check-result">
        {result.state === "idle"
          ? "Runs the same checks on your device, with nothing sent anywhere."
          : result.state === "working"
            ? "Hashing the envelope and checking the signature…"
            : result.state === "failed"
              ? "The check could not run in this browser. The command below does the same thing."
              : describe(result) + (forThisPact ? "" : " These two checks say the envelope is genuine. They do not make it this pact's: it names a different pact.")}
      </p>
    </div>
  );
}

function describe(r: { proofHash: boolean; signature: "valid" | "invalid" | "unsupported" }): string {
  const proof = r.proofHash ? "The proof hash matches the condition and evidence." : "The proof hash does NOT match the condition and evidence.";
  const signature =
    r.signature === "valid"
      ? "The signature is the verifier's."
      : r.signature === "invalid"
        ? "The signature does NOT verify against the verifier's key."
        : "This browser can't check Ed25519 signatures, so the signature was not checked here.";
  return `Checked on this device. ${proof} ${signature}`;
}
