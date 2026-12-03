/**
 * `/status` — whether Studio's own machinery is keeping up, from the health checks it has recorded.
 *
 * A status page that is quietly wrong is worse than none, so this one says when its last check was, calls
 * its own record stale when that is too long ago, and shows a day with no checks as a gap, not as green.
 */
import { formatStamp } from "@/app/pacts/list";
import { approxDuration } from "@/lib/release";
import { percent } from "@/lib/stats";
import { readStatus, type SignalStatus, type StatusView } from "@/lib/status";
import { readLastCanary, type LastCanary } from "@/lib/canary";

export const dynamic = "force-dynamic";

export const metadata = { title: "Status — Pactwright Studio" };

export default async function StatusPage() {
  const now = new Date();
  const view = await readStatus(now);
  // `undefined`: the table could not be read; `null`: no run recorded yet. Neither hides the checks above.
  const canary = await readLastCanary().catch((err: unknown) => {
    console.error("status page: canary runs unreadable:", err instanceof Error ? err.message : err);
    return undefined;
  });

  return (
    <main className="shell">
      <article className="panel panel--head board">
        <h1>Status</h1>
        <p className="prose">
          Whether Studio is keeping up with the chain, from the health checks it has recorded. The contract does not
          depend on any of this: money in a pact moves by the contract&apos;s rules whether Studio is up or not.
        </p>
        <Body view={view} now={now} />
        <LastPurchase canary={canary} now={now} />
      </article>
    </main>
  );
}

function Body({ view, now }: { view: StatusView; now: Date }) {
  if (view.kind === "unavailable") {
    return (
      <p className="empty-note" role="alert" data-testid="status-unavailable">
        The record of health checks can&apos;t be read right now — the database did not answer. That is itself a problem
        with Studio, and it says nothing about the chain or the contract.
      </p>
    );
  }
  if (view.kind === "empty") {
    return (
      <p className="empty-note" data-testid="status-empty">
        No health check has been recorded yet, so there is no status to report. Checks are recorded each time{" "}
        <a href="/api/ops/health">the health endpoint</a> is called; on a new deployment that has not happened.
      </p>
    );
  }

  const ago = approxDuration((now.getTime() - view.lastChecked.getTime()) / 1000);
  const failing = view.signals.filter((s) => !s.healthy);

  return (
    <>
      <div
        className="clock-verdict"
        data-tone={view.stale ? "warning" : view.allHealthy ? "open" : "warning"}
        data-testid={view.stale ? "status-stale" : view.allHealthy ? "status-ok" : "status-failing"}
      >
        <h2 className="status-headline">
          {view.stale
            ? "This record is out of date"
            : view.allHealthy
              ? "Every check passed"
              : `${failing.length} of ${view.signals.length} checks ${failing.length === 1 ? "is" : "are"} failing`}
        </h2>
        <p>
          {view.stale
            ? `The last health check was ${ago} ago (${formatStamp(view.lastChecked)}), so what is below describes then, not now. Nothing is calling the health check on schedule.`
            : `Last checked ${ago} ago, at ${formatStamp(view.lastChecked)}.`}
        </p>
      </div>

      <section aria-labelledby="checks-title" className="doc-section">
        <h2 id="checks-title">Checks</h2>
        <ul className="status-list" data-testid="status-signals">
          {view.signals.map((s) => (
            <Signal key={s.signal} signal={s} now={now} />
          ))}
        </ul>
        <p className="prose release-fine-print">
          Each row shows the last {view.windowDays} days, oldest on the left. A day with no checks is a gap, not a pass.
          The numbers behind each check are at <a href="/api/ops/health">/api/ops/health</a>.
        </p>
      </section>
    </>
  );
}

function Signal({ signal, now }: { signal: SignalStatus; now: Date }) {
  const rate = percent(signal.passed, signal.runs);
  return (
    <li className="status-row" data-healthy={signal.healthy}>
      <div className="status-row-head">
        <span className="stamp stamp--small" data-ink={signal.healthy ? "teal" : "red"}>
          {signal.healthy ? "Passing" : "Failing"}
        </span>
        <strong>{signal.label}</strong>
      </div>
      <p className="status-meaning">
        {signal.meaning}
        {signal.failingSince
          ? ` Failing for ${approxDuration((now.getTime() - signal.failingSince.getTime()) / 1000)}, since ${formatStamp(signal.failingSince)}.`
          : ""}
      </p>
      <ol className="status-days" aria-label={`${signal.label}: the last ${signal.days.length} days`}>
        {signal.days.map((day, i) => {
          const state = day === null ? "none" : day.passed === day.runs ? "pass" : day.passed === 0 ? "fail" : "mixed";
          const words =
            day === null ? "no checks" : day.passed === day.runs ? `${day.runs} checks, all passed` : `${day.passed} of ${day.runs} checks passed`;
          return (
            <li key={i} data-state={state} title={day ? `${day.date}: ${words}` : words}>
              <span className="visually-hidden">{day ? `${day.date}: ${words}` : words}</span>
            </li>
          );
        })}
      </ol>
      <p className="status-meaning">
        {signal.runs === 0
          ? "No checks in this period."
          : `${signal.passed} of ${signal.runs} checks passed${rate == null ? "" : ` (${rate}%)`}.`}
      </p>
    </li>
  );
}

const STAGE_WORDS: Record<string, string> = {
  offer: "reading the seller's terms",
  buy: "paying",
  receipt: "checking the delivery receipt",
  evidence: "publishing the delivered bytes",
  verdict: "getting a verdict",
  sweep: "returning the test money",
};

function LastPurchase({ canary, now }: { canary: LastCanary | null | undefined; now: Date }) {
  const verifier = process.env.VERIFIER_URL?.trim().replace(/\/+$/, "");
  return (
    <section aria-labelledby="canary-title" className="doc-section" data-testid="canary">
      <h2 id="canary-title">Last live purchase</h2>
      {canary === undefined ? (
        <p className="empty-note" role="alert" data-testid="canary-unavailable">
          The record of live purchases can&apos;t be read right now.
        </p>
      ) : canary === null ? (
        <p className="empty-note" data-testid="canary-empty">
          No live purchase has been recorded yet. Every six hours a scheduled job buys from the demo seller on testnet and
          records what happened here.
        </p>
      ) : (
        <div className="status-row" data-healthy={canary.ok} data-testid={canary.ok ? "canary-ok" : "canary-failed"}>
          <div className="status-row-head">
            <span className="stamp stamp--small" data-ink={canary.ok ? "teal" : "red"}>
              {canary.ok ? "Completed" : "Failed"}
            </span>
            <strong>{approxDuration((now.getTime() - canary.recordedAt.getTime()) / 1000)} ago, at {formatStamp(canary.recordedAt)}</strong>
          </div>
          <p className="status-meaning">
            {canary.ok
              ? "A real testnet purchase was paid, delivered with a signed receipt, and judged ALLOW by the verifier."
              : `It stopped while ${STAGE_WORDS[canary.failedAt ?? ""] ?? "running"}${canary.error ? `: ${canary.error}` : "."}${
                  canary.lastPassAt ? ` The last complete purchase was at ${formatStamp(canary.lastPassAt)}.` : " No purchase has completed yet."
                }`}
          </p>
          <dl className="status-meaning">
            {canary.pactId ? (
              <>
                <dt>Pact</dt>
                <dd><code>{canary.pactId}</code></dd>
              </>
            ) : null}
            {canary.paymentTx ? (
              <>
                <dt>Payment</dt>
                <dd><a href={`https://stellar.expert/explorer/testnet/tx/${canary.paymentTx}`}>{canary.paymentTx.slice(0, 12)}…</a></dd>
              </>
            ) : null}
            {canary.envelopeSha256 ? (
              <>
                <dt>Signed verdict</dt>
                <dd>
                  {verifier ? (
                    <a href={`${verifier}/v1/envelopes/${canary.envelopeSha256}`}>{canary.verdict ?? "envelope"} · {canary.envelopeSha256.slice(0, 12)}…</a>
                  ) : (
                    <code>{canary.envelopeSha256}</code>
                  )}
                </dd>
              </>
            ) : null}
          </dl>
        </div>
      )}
    </section>
  );
}
