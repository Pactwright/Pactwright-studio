/**
 * `/release` — money in escrow that anyone can send back to its buyer now, and what opens next. ADR-021.
 *
 * The contract's `release` needs no signature; the only thing missing was a place that shows when it is
 * due. This page sorts the index by that rule. Each pact's own page confirms against the chain before it
 * offers to send anything.
 */
import { shortId } from "@/app/pacts/list";
import { StateBadge } from "@/components/StateBadge";
import { formatUsdc } from "@/lib/format";
import { approxDuration, type ReleaseRule } from "@/lib/release";
import { BOARD_LIMIT, readBoard, type BoardView } from "@/lib/release-board";
import { ledgerGapWords } from "@/lib/release-chain";

export const dynamic = "force-dynamic";

export const metadata = { title: "Release board — Pactwright Studio" };

const RULE_WORDS: Record<ReleaseRule, string> = {
  denied: "Verifier denied",
  silence: "No verdict in time",
  deadline: "Seller never settled",
};

export default async function ReleasePage() {
  const view = await readBoard();

  return (
    <main className="shell">
      <article className="panel panel--head board">
        <h1>Release board</h1>
        <p className="prose">
          Escrow that the contract says belongs back with the buyer. Anyone may return it — no signature, no
          permission — and the money only ever goes to the buyer. Open a pact to have Studio check it on-chain and
          send it.
        </p>
        <Body view={view} />
      </article>
    </main>
  );
}

function Body({ view }: { view: BoardView }) {
  if (view.kind === "unavailable") {
    return (
      <p className="empty-note" role="alert" data-testid="board-unavailable">
        Studio&apos;s pact index can&apos;t be read right now — the database did not answer. No money is at risk from
        this: the escrow stays in the contract and the deadlines still run. Try again in a minute.
      </p>
    );
  }

  if (view.total === 0) {
    return (
      <p className="empty-note" data-testid="board-empty">
        No pact is holding money in escrow right now, so there is nothing to release. When one is, it appears here
        with the ledger at which anyone can return it. <a href="/pacts">Browse the ledger</a>
      </p>
    );
  }

  const now = view.ledger.ok ? view.ledger.reading.sequence : null;
  const rate = view.ledger.ok ? view.ledger.reading.secondsPerLedger : 5;
  const next = view.pending[0];

  return (
    <>
      {view.ledger.ok ? (
        <p className="prose" data-testid="board-ledger">
          {view.total} {view.total === 1 ? "pact holds" : "pacts hold"} money in escrow by Studio&apos;s index. The chain is
          at ledger <span className="mono">{view.ledger.reading.sequence.toLocaleString("en-US")}</span>.
        </p>
      ) : (
        <p className="notice" role="note" data-testid="board-no-ledger">
          {ledgerGapWords(view.ledger.gap ?? "no-answer")}, so Studio can only list these pacts with their deadlines,
          not say which have passed. Denied pacts are releasable whatever the ledger.
        </p>
      )}
      {view.truncated ? (
        <p className="notice" role="note">
          Showing the oldest {BOARD_LIMIT} open pacts; there are more.
        </p>
      ) : null}

      <section aria-labelledby="open-title" className="doc-section">
        <h2 id="open-title">Can be returned now</h2>
        {view.open.length === 0 ? (
          <p className="empty-note" data-testid="board-none-open">
            Nothing is releasable right now.{" "}
            {next && now != null
              ? `The next pact opens at ledger ${next.opensAt.toLocaleString("en-US")}, in ${approxDuration((next.opensAt - now) * rate)}.`
              : "Every open pact is still inside its deadlines."}
          </p>
        ) : (
          <div className="ledger-wrap">
            <table className="ledger" data-testid="board-open">
              <caption className="visually-hidden">Pacts whose escrow can be returned to the buyer now, longest waiting first.</caption>
              <thead>
                <tr>
                  <th scope="col">Pact</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col">Why</th>
                  <th scope="col" className="secondary">Waiting</th>
                </tr>
              </thead>
              <tbody>
                {view.open.map(({ pact, rule, since }) => (
                  <tr key={pact.pact_id}>
                    <td className="mono">
                      <a href={`/pact/${pact.pact_id}`}>{shortId(pact.pact_id)}</a>
                    </td>
                    <td className="mono num">{formatUsdc(pact.cap)}</td>
                    <td>{RULE_WORDS[rule]}</td>
                    <td className="secondary">
                      {since == null ? "Since the verdict" : now != null ? approxDuration((now - since) * rate) : "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {view.pending.length > 0 ? (
        <section aria-labelledby="pending-title" className="doc-section">
          <h2 id="pending-title">Opens next</h2>
          <div className="ledger-wrap">
            <table className="ledger" data-testid="board-pending">
              <caption className="visually-hidden">Pacts still inside their deadlines, soonest to open first.</caption>
              <thead>
                <tr>
                  <th scope="col">Pact</th>
                  <th scope="col" className="num">Amount</th>
                  <th scope="col">Opens at ledger</th>
                  <th scope="col" className="secondary">In</th>
                </tr>
              </thead>
              <tbody>
                {view.pending.map(({ pact, opensAt }) => (
                  <tr key={pact.pact_id}>
                    <td className="mono">
                      <a href={`/pact/${pact.pact_id}`}>{shortId(pact.pact_id)}</a>
                    </td>
                    <td className="mono num">{formatUsdc(pact.cap)}</td>
                    <td className="mono">{opensAt.toLocaleString("en-US")}</td>
                    <td className="secondary">{now != null ? approxDuration((opensAt - now) * rate) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {view.unsorted.length > 0 ? (
        <section aria-labelledby="unsorted-title" className="doc-section">
          <h2 id="unsorted-title">{view.ledger.ok ? "Deadlines not indexed" : "Can't sort without the ledger"}</h2>
          <ul className="board-unsorted" data-testid="board-unsorted">
            {view.unsorted.map((pact) => (
              <li key={pact.pact_id}>
                <a className="mono" href={`/pact/${pact.pact_id}`}>
                  {shortId(pact.pact_id)}
                </a>{" "}
                <StateBadge state={pact.state} /> {formatUsdc(pact.cap)} USDC · verdict by ledger{" "}
                {pact.verdict_deadline ?? "?"} · settle by ledger {pact.settle_deadline ?? "?"}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}
