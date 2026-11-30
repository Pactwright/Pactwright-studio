"use client";

import { useActionState } from "react";
import { TxLink } from "@/components/TxLink";
import { openPact } from "./actions";
import { initialTryState, type TryState } from "./state";

/**
 * One button. While it works it says what it is doing, because opening a pact is a real transaction that
 * takes several seconds to confirm. Afterwards it shows the pact, or what went wrong and whether trying
 * again can help.
 */
export function TryForm({ amount, disabledReason }: { amount: string; disabledReason: string | null }) {
  const [state, formAction, pending] = useActionState<TryState, FormData>(openPact, initialTryState);
  const outcome = state.outcome;

  if (outcome?.kind === "opened") {
    return (
      <div className="release-result" data-tone="done" role="status" data-testid="try-opened">
        <p>
          Opened. {amount} test USDC is now locked in the contract under pact{" "}
          <code className="hash-code">{outcome.pactId}</code>.
        </p>
        <p className="block-meta">
          Transaction <TxLink hash={outcome.txHash} />
        </p>
        <p>
          {outcome.indexed ? (
            <a className="cta" href={`/pact/${outcome.pactId}`}>
              Watch its deadlines
            </a>
          ) : (
            <>
              Studio hasn&apos;t indexed it yet. <a href={`/pact/${outcome.pactId}`}>Its page</a> appears after the next
              sync; the transaction above is the proof it exists.
            </>
          )}
        </p>
        <p className="release-fine-print">
          Nobody delivers anything for a demo pact, so no verdict comes. After ledger {outcome.verdictDeadline.toLocaleString("en-US")} the
          contract lets anyone release it, and the money goes back to the demo account.
        </p>
      </div>
    );
  }

  return (
    <form action={formAction} className="release-form" data-testid="try-form" aria-busy={pending}>
      {outcome?.kind === "failed" ? (
        <div className="release-result" data-tone="failed" role="alert" data-testid="try-failed">
          <p>{outcome.message}</p>
        </div>
      ) : null}
      {disabledReason ? (
        <p className="notice" role="note" data-testid="try-disabled">
          {disabledReason}
        </p>
      ) : outcome?.kind === "failed" && !outcome.retryable ? null : (
        <p className="actions">
          <button type="submit" className="cta" disabled={pending} aria-describedby="try-fine-print">
            {pending ? "Opening the pact…" : outcome?.kind === "failed" ? "Try again" : `Open a ${amount} USDC demo pact`}
          </button>
        </p>
      )}
      <p className="prose release-fine-print" id="try-fine-print">
        {pending
          ? "Signing with the demo account and waiting for the network to confirm. This takes up to half a minute; leave the page open."
          : "You don't need a wallet, and nothing is asked of you. The demo account pays; the terms are fixed."}
      </p>
    </form>
  );
}
