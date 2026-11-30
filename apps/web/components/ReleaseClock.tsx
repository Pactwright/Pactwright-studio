/**
 * The pact page's deadline clock: where the two deadlines stand, who can move the money now, and — when the
 * contract allows it — a way for anyone to return the escrow to the buyer. ADR-021.
 *
 * Server component. Every state is a sentence written for the person reading it; none of them is a blank
 * area or a spinner that never ends.
 */
import { ReleaseForm } from "@/app/pact/[id]/release-form";
import { formatUsdc } from "@/lib/format";
import { approxDuration, ruleReason, type DeadlineReading } from "@/lib/release";
import { ledgerGapWords } from "@/lib/release-chain";
import type { ClockPact, ReleaseView } from "@/lib/release-view";

type Tone = "open" | "waiting" | "closed" | "unknown" | "warning";

export function ReleaseClock({ pact, view }: { pact: ClockPact & { to_seller: string; to_buyer: string }; view: ReleaseView }) {
  const amount = formatUsdc(pact.cap);
  const verdict = verdictText(view, pact);

  return (
    <section className="panel clock" aria-labelledby="clock-title" data-testid="release-clock">
      <h2 id="clock-title">Deadlines and who can move the money</h2>

      {view.ledger.ok ? (
        <p className="prose clock-now">
          The chain is at ledger <span className="mono">{view.ledger.reading.sequence.toLocaleString("en-US")}</span>
          {view.ledger.reading.measured
            ? `, closing one about every ${view.ledger.reading.secondsPerLedger.toFixed(1)} s over the last hour.`
            : ". Times below assume about 5 s per ledger."}
        </p>
      ) : (
        <p className="notice clock-now" role="note" data-testid="clock-no-ledger">
          {ledgerGapWords(view.ledger.gap)}, so Studio can&apos;t say whether these deadlines have passed. The
          ledger numbers are exact; compare them with the chain on stellar.expert.
        </p>
      )}

      {view.verdict || view.settle ? (
        <ol className="deadline-rail">
          {view.verdict ? (
            <DeadlineRow
              label="Verdict deadline"
              reading={view.verdict}
              known={view.ledger.ok}
              meaning={verdictMeaning(pact.state, view.ledger.ok && view.verdict.passed)}
            />
          ) : null}
          {view.settle ? (
            <DeadlineRow
              label="Settle deadline"
              reading={view.settle}
              known={view.ledger.ok}
              meaning={settleMeaning(pact.state, view.ledger.ok && view.settle.passed)}
            />
          ) : null}
        </ol>
      ) : null}

      <div className="clock-verdict" data-tone={verdict.tone} data-testid={`clock-${verdict.id}`}>
        <h3>{verdict.title}</h3>
        <p>{verdict.body}</p>
        {verdict.id === "releasable" ? (
          view.sponsored ? (
            <ReleaseForm pactId={pact.pact_id} amount={amount} buyer={pact.buyer} />
          ) : (
            <SelfServe command={view.command} />
          )
        ) : null}
      </div>
    </section>
  );
}

function DeadlineRow({ label, reading, known, meaning }: { label: string; reading: DeadlineReading; known: boolean; meaning: string }) {
  const status = !known ? "unknown" : reading.passed ? "passed" : "upcoming";
  return (
    <li className="deadline" data-status={status}>
      <span className="field-label">{label}</span>
      <span className="value mono">Ledger {reading.ledger.toLocaleString("en-US")}</span>
      <span className="deadline-when">
        {!known
          ? "Not known whether it has passed"
          : reading.passed
            ? `Passed ${reading.approx} ago`
            : reading.ledgersAway === 0
              ? "This ledger"
              : `In ${reading.approx} (${reading.ledgersAway.toLocaleString("en-US")} ledgers)`}
      </span>
      <span className="deadline-meaning">{meaning}</span>
    </li>
  );
}

function SelfServe({ command }: { command: string | null }) {
  return (
    <div className="release-result" data-tone="failed" data-testid="release-self-serve">
      <p>
        This Studio has no sponsor configured to pay the network fee, so it can&apos;t send the release for you.
        {command ? " Anyone can send it with the Stellar CLI; the money goes to the buyer whoever sends it:" : " Anyone can call the contract's release function; the money goes to the buyer whoever sends it."}
      </p>
      {command ? (
        <pre className="release-command">
          <code>{command}</code>
        </pre>
      ) : null}
    </div>
  );
}

interface VerdictText {
  id: string;
  tone: Tone;
  title: string;
  body: string;
}

function verdictText(view: ReleaseView, pact: ClockPact & { to_seller: string; to_buyer: string }): VerdictText {
  const amount = formatUsdc(pact.cap);
  const w = view.window;

  if (!w) {
    return {
      id: "cant-tell",
      tone: "unknown",
      title: "Can't tell yet",
      body: "Whether the money can be freed depends on the current ledger, which Studio couldn't read. Nothing has been lost: the escrow stays where the contract holds it until a deadline passes or the seller settles.",
    };
  }

  switch (w.kind) {
    case "not-escrow":
      return {
        id: "not-escrow",
        tone: "closed",
        title: "No escrow to release",
        body: "This is an exact-refund pact: the buyer paid the seller directly, and a refund after a DENY comes from the seller's RefundVault. The contract's deadlines don't hold any money here.",
      };
    case "closed":
      return {
        id: "closed",
        tone: "closed",
        title: "Closed — the money has moved",
        body: `${formatUsdc(pact.to_seller)} USDC went to the seller and ${formatUsdc(pact.to_buyer)} USDC back to the buyer. The deadlines no longer matter.`,
      };
    case "unknown":
      return {
        id: "unknown",
        tone: "unknown",
        title: "Deadlines not indexed",
        body: "Studio's copy of this pact has no deadlines, so it can't say when the money can be freed. The contract still enforces them; check the opening transaction on stellar.expert.",
      };
    case "pending": {
      const opens = view.ledger.ok
        ? ` If nothing happens first, anyone can return the full ${amount} USDC to the buyer from ledger ${w.opensAt.toLocaleString("en-US")}, ${inFuture(w.opensAt - view.ledger.reading.sequence, view.ledger.reading.secondsPerLedger)}.`
        : "";
      const who =
        w.holder === "seller"
          ? "The seller can still settle what it is owed."
          : w.rule === "silence"
            ? "The verifier is still within its window to judge the delivery. If it stays silent, this pact's policy refunds the buyer."
            : pact.metered
              ? "The seller can still close the meter for the units used."
              : "The verifier is still within its window. If it stays silent, this pact's policy pays the seller, who can then settle.";
      return { id: "pending", tone: "waiting", title: "Nobody can return the money yet", body: `${who}${opens}` };
    }
    case "open":
      return openText(view, w.rule, w.since, amount);
  }
}

function openText(view: ReleaseView, rule: "denied" | "silence" | "deadline", since: number | null, amount: string): VerdictText {
  const ago =
    since != null && view.ledger.ok && view.ledger.reading.sequence >= since
      ? ` It has been possible since ledger ${since.toLocaleString("en-US")}, ${approxDuration((view.ledger.reading.sequence - since) * view.ledger.reading.secondsPerLedger)} ago.`
      : "";
  const check = view.check;

  if (!check || check.kind === "unreachable") {
    return {
      id: "unconfirmed",
      tone: "warning",
      title: "Probably releasable — not confirmed",
      body: `By Studio's copy, the ${amount} USDC can go back to the buyer.${ago} Studio couldn't confirm that with the chain just now, so it won't offer to send anything. Reload in a minute.`,
    };
  }

  switch (check.kind) {
    case "releasable": {
      const fee = xlm(check.resourceFeeStroops);
      const cost =
        check.restores > 0
          ? ` The contract has been idle long enough that ${check.restores} of its ledger entries were archived; this call restores them first, so its fee is about ${fee} XLM${view.sponsored ? ", paid by Studio's sponsor" : ""}.`
          : fee
            ? ` The network fee is about ${fee} XLM${view.sponsored ? ", paid by Studio's sponsor" : ""}.`
            : "";
      return {
        id: "releasable",
        tone: "open",
        title: `The buyer's ${amount} USDC can be returned now`,
        body: `${ruleReason(rule)}${ago} The contract lets anyone do this, and the chain confirms it would succeed.${cost}`,
      };
    }
    case "closed-on-chain":
      return {
        id: "closed-on-chain",
        tone: "closed",
        title: "Already closed on-chain",
        body: "The chain has already settled or released this pact. Studio's copy is behind and catches up at the next sync; nothing needs doing.",
      };
    case "not-releasable":
      return {
        id: "chain-disagrees",
        tone: "warning",
        title: "The chain says not yet",
        body: "Studio's copy says this pact can be released, but the contract disagrees — most likely a verdict or settlement Studio hasn't indexed yet. Nothing to do here; this page catches up at the next sync.",
      };
    case "unknown-pact":
      return {
        id: "unknown-on-chain",
        tone: "warning",
        title: "The contract doesn't know this pact",
        body: "Studio indexed this pact, but the configured contract has no record of it. Studio may be pointed at a different deployment than the one this pact was opened on.",
      };
    case "rejected":
      return {
        id: "rejected",
        tone: "warning",
        title: "The contract refused",
        body: `Simulating the release failed with contract error #${check.code}, so nothing is offered. Report it with this pact's ID.`,
      };
  }
}

function inFuture(ledgers: number, secondsPerLedger: number): string {
  return ledgers <= 0 ? "now" : `in ${approxDuration(ledgers * secondsPerLedger)}`;
}

/** Stroops of XLM as "11.83"; null for nothing to show. A fee estimate needs no more precision. */
function xlm(stroops: string): string | null {
  const n = Number(stroops);
  if (!Number.isFinite(n) || n <= 0) return null;
  const value = n / 10_000_000;
  return value < 0.01 ? "0.01" : value.toFixed(2);
}

/** What each deadline means for this pact now, in the tense that matches where it stands. */
function verdictMeaning(state: string, passed: boolean): string {
  if (state === "allowed" || state === "denied") return "The verifier recorded its verdict before this deadline.";
  if (state !== "funded") return "The window in which the verifier could record a verdict.";
  return passed
    ? "The verifier could record a verdict until this ledger. It didn't."
    : "Until it passes, the verifier can record its verdict on-chain.";
}

function settleMeaning(state: string, passed: boolean): string {
  if (state !== "funded" && state !== "allowed" && state !== "denied") return "The window in which the seller could settle.";
  return passed
    ? "The seller could settle until this ledger. Since then, anyone can return the escrow to the buyer."
    : "Until it passes, the seller can settle what it is owed. After it, anyone can return the escrow to the buyer.";
}
