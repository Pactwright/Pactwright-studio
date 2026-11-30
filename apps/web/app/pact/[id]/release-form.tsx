"use client";

import { useActionState } from "react";
import { TxLink } from "@/components/TxLink";
import { releasePact } from "./actions";
import { initialReleaseState, type ReleaseFormState } from "./release-state";

/**
 * The one button that moves money in Studio. It says what it will do before it is pressed, shows that it is
 * working while the sponsor submits (which can take tens of seconds), and after the press shows either the
 * transaction, or what went wrong and what the visitor can do instead. Without JavaScript the form still
 * posts to the same server action.
 */
export function ReleaseForm({ pactId, amount, buyer }: { pactId: string; amount: string; buyer: string }) {
  const [state, formAction, pending] = useActionState<ReleaseFormState, FormData>(releasePact, initialReleaseState);
  const outcome = state.outcome;

  if (outcome?.kind === "submitted") {
    return (
      <div className="release-result" data-tone="done" role="status" data-testid="release-submitted">
        <p>{outcome.message}</p>
        <p className="block-meta">
          Transaction <TxLink hash={outcome.txHash} />
        </p>
      </div>
    );
  }

  if (outcome?.kind === "settled-elsewhere") {
    return (
      <div className="release-result" data-tone="done" role="status" data-testid="release-already-closed">
        <p>{outcome.message}</p>
      </div>
    );
  }

  return (
    <form action={formAction} className="release-form" data-testid="release-form" aria-busy={pending}>
      <input type="hidden" name="pact_id" value={pactId} />
      {outcome?.kind === "failed" ? (
        <div className="release-result" data-tone="failed" role="alert" data-testid="release-failed">
          <p>{outcome.message}</p>
          {outcome.command ? (
            <pre className="release-command">
              <code>{outcome.command}</code>
            </pre>
          ) : null}
        </div>
      ) : null}
      {outcome?.kind === "failed" && !outcome.retryable ? null : (
        <p className="actions">
          <button type="submit" className="cta" disabled={pending} aria-describedby="release-fine-print">
            {pending ? "Sending the release…" : outcome?.kind === "failed" ? "Try again" : `Return ${amount} USDC to the buyer`}
          </button>
        </p>
      )}
      <p className="prose release-fine-print" id="release-fine-print">
        {pending
          ? "Checking the pact on-chain, then handing the call to the sponsor. This can take up to a minute; leave the page open."
          : `The whole amount goes to the buyer (${buyer.slice(0, 4)}…${buyer.slice(-4)}), never to you or to Studio. Studio checks the contract first and sends nothing it would refuse.`}
      </p>
    </form>
  );
}
