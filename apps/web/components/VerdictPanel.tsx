/**
 * The pact page's verdict section: what the verifier decided, the rules that produced the decision, the
 * evidence it read, and whether its signed envelope holds up.
 *
 * "Verified" is said only when the envelope is sound and is this pact's own. A validly signed envelope for
 * a different pact is called exactly that.
 */
import { VerdictBrowserCheck } from "@/components/VerdictBrowserCheck";
import { TxLink, AccountLink } from "@/components/TxLink";
import { proves, type EnvelopeResult, type VerdictView } from "@/lib/verdict-view";

export function VerdictPanel({ pactId, view }: { pactId: string; view: VerdictView }) {
  const { chain, envelope } = view;
  return (
    <section className="panel clock" aria-labelledby="verdict-title" data-testid="verdict-panel">
      <h2 id="verdict-title">The verdict</h2>
      <p className="prose">
        The contract recorded <strong>{chain.decision}</strong>
        {chain.decision === "ALLOW" && chain.amount ? `, with ${chain.amount} USDC owed to the seller` : ""}
        {chain.ledger != null ? ` at ledger ${chain.ledger.toLocaleString("en-US")}` : ""}.
        {chain.txHash ? (
          <>
            {" "}
            Transaction <TxLink hash={chain.txHash} />
          </>
        ) : null}
      </p>
      <EnvelopeSection pactId={pactId} envelope={envelope} hash={chain.envelopeHash} />
    </section>
  );
}

function EnvelopeSection({ pactId, envelope, hash }: { pactId: string; envelope: EnvelopeResult; hash: string | null }) {
  if (envelope.kind !== "loaded") {
    const text = missingText(envelope);
    return (
      <div className="clock-verdict" data-tone="unknown" data-testid={`envelope-${envelope.kind}`}>
        <h3>{text.title}</h3>
        <p>{text.body}</p>
        {hash ? (
          <p className="release-fine-print">
            Envelope hash recorded on-chain: <code className="hash-code">{hash}</code>
          </p>
        ) : null}
      </div>
    );
  }

  const { envelope: env, checks, agreement, source } = envelope;
  const sound = checks.proofHash && checks.signature === "valid";
  const proven = proves(envelope);
  const tone = proven ? "open" : "warning";

  return (
    <>
      <div className="clock-verdict" data-tone={tone} data-testid={proven ? "envelope-proven" : "envelope-not-proven"}>
        <h3>{headline(envelope, sound)}</h3>
        <ul className="check-list">
          <Check ok={checks.proofHash} yes="The proof hash matches the condition and evidence listed." no="The proof hash does not match the condition and evidence listed." />
          <Check
            ok={checks.signature === "valid"}
            yes="The signature is the named verifier's, over exactly these contents."
            no={checks.signature === "unsupported" ? "The signature could not be checked here." : "The signature does not verify against the named verifier."}
          />
          <Check
            ok={agreement.samePact}
            yes="The envelope is about this pact."
            no={`The envelope is about a different pact (${env.agreementId.slice(0, 8)}…). Envelopes are stored under a hash of the condition and evidence, so two pacts judged on the same files share one; this envelope does not prove this pact's verdict.`}
          />
          <Check ok={agreement.sameCondition} yes="It judges the condition this pact froze." no="It judges a different condition from the one this pact froze." />
          <Check ok={agreement.sameDecision} yes="Its decision is the one the contract recorded." no={`It says ${env.verdict.decision}, which is not what the contract recorded.`} />
        </ul>
      </div>

      <dl className="form-grid">
        <div>
          <dt className="field-label">Signed by</dt>
          <dd className="value">
            <AccountLink address={env.verifier} />
          </dd>
        </div>
        <div>
          <dt className="field-label">Rule set</dt>
          <dd className="value mono">{env.verdict.policyVersion}</dd>
        </div>
        <div>
          <dt className="field-label">Signed at</dt>
          <dd className="value mono">{env.timestamp}</dd>
        </div>
        <div>
          <dt className="field-label">Reason codes</dt>
          <dd className="value mono">{env.verdict.reasons.join(", ") || "none"}</dd>
        </div>
      </dl>
      <p className="prose" data-testid="verdict-model">
        The model is not named in the envelope: it records the rule set and what each rule found, and does not say
        which model read the delivery.
      </p>

      <h3 className="verdict-sub" id="rules-title">
        Rules that fired
      </h3>
      {env.criteria.length === 0 ? (
        <p className="empty-note">The envelope lists no criteria, so the decision rests on its reason codes alone.</p>
      ) : (
        <div className="ledger-wrap">
          <table className="ledger" aria-labelledby="rules-title" data-testid="verdict-rules">
            <thead>
              <tr>
                <th scope="col">Rule</th>
                <th scope="col">Result</th>
                <th scope="col">What it found</th>
                <th scope="col" className="secondary">Blocks payment</th>
              </tr>
            </thead>
            <tbody>
              {env.criteria.map((c) => (
                <tr key={c.id}>
                  <td className="mono">{c.id}</td>
                  <td>
                    <span className="stamp stamp--small" data-ink={c.result === "PASS" ? "teal" : c.result === "FAIL" ? "red" : "indigo"}>
                      {c.result}
                    </span>
                  </td>
                  <td className="wrap">{c.reason || c.code}</td>
                  <td className="secondary">{c.mandatory ? "Yes" : "No, informational"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <h3 className="verdict-sub">Evidence it read</h3>
      {env.evidence.length === 0 ? (
        <p className="empty-note">The envelope lists no evidence.</p>
      ) : (
        <ul className="board-unsorted" data-testid="verdict-evidence">
          {env.evidence.map((e) => (
            <li key={e.sha256} className="wrap-anywhere">
              {e.type}, {e.mimeType} · sha256 <code className="mono">{e.sha256}</code>
            </li>
          ))}
        </ul>
      )}

      <VerdictBrowserCheck envelope={env} forThisPact={agreement.samePact} />
      <p className="release-fine-print wrap-anywhere">
        Or from a terminal: <code>pactwright envelope {source} --expect-pact {pactId}</code>
      </p>
    </>
  );
}

function Check({ ok, yes, no }: { ok: boolean; yes: string; no: string }) {
  return (
    <li data-ok={ok}>
      <span className="check-mark" aria-hidden="true">
        {ok ? "✓" : "✗"}
      </span>
      <span className="visually-hidden">{ok ? "Passed: " : "Failed: "}</span>
      {ok ? yes : no}
    </li>
  );
}

function headline(result: Extract<EnvelopeResult, { kind: "loaded" }>, sound: boolean): string {
  if (proves(result)) return "Verified: the verifier's signed envelope backs this verdict";
  if (!sound) return "The envelope does not hold up";
  if (!result.agreement.samePact) return "A valid envelope, but for a different pact";
  return "A valid envelope that does not match this pact";
}

function missingText(result: Exclude<EnvelopeResult, { kind: "loaded" }>): { title: string; body: string } {
  switch (result.kind) {
    case "no-verifier":
      return {
        title: "Envelope not shown",
        body: "This Studio isn't connected to a verifier, so it can't fetch the signed envelope behind this verdict. The verdict itself is on-chain and stands without it.",
      };
    case "no-hash":
      return { title: "No envelope recorded", body: "The on-chain verdict carries no envelope hash, so there is no envelope to look up." };
    case "not-found":
      return {
        title: "The verifier has no envelope under this hash",
        body: "The contract recorded an envelope hash, but the verifier Studio asks does not serve one for it. A different verifier may have signed this verdict, or it did not keep the envelope.",
      };
    case "unreachable":
      return { title: "The verifier didn't answer", body: "Studio couldn't fetch the envelope just now. The on-chain verdict is unaffected. Reload in a minute." };
    case "malformed":
      return { title: "What the verifier served is not an envelope", body: `Studio fetched something under this hash, but ${result.reason}. Nothing could be checked.` };
  }
}
