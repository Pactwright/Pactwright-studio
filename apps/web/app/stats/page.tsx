/**
 * `/stats` — what has happened to the pacts Studio has indexed: outcomes, where the money went, and how
 * long verdicts take.
 *
 * Counted from the index on each request. It is small on testnet and mostly demo traffic, and the page says
 * that instead of dressing the numbers up.
 */
import { StateBadge } from "@/components/StateBadge";
import { formatUsdc, modeName } from "@/lib/format";
import { TimingStat } from "@/components/TimingStat";
import { percent, readStats, returnedShare, type Stats } from "@/lib/stats";

export const dynamic = "force-dynamic";

export const metadata = { title: "Network stats — Pactwright Studio" };

export default async function StatsPage() {
  let stats: Stats | null;
  try {
    stats = await readStats();
  } catch (err) {
    console.error("stats page: index unreadable:", err instanceof Error ? err.message : err);
    stats = null;
  }

  return (
    <main className="shell">
      <article className="panel panel--head board">
        <h1>Network stats</h1>
        <p className="prose">
          Counted from every pact Studio has indexed on this network. A pact opened since the last sync is not
          here yet, and this is testnet: most of these purchases are demos.
        </p>
        <Body stats={stats} />
      </article>
    </main>
  );
}

function Body({ stats }: { stats: Stats | null }) {
  if (!stats) {
    return (
      <p className="empty-note" role="alert" data-testid="stats-unavailable">
        The index can&apos;t be read right now — the database did not answer. These numbers are not zero, they are
        unavailable. Try again in a minute.
      </p>
    );
  }

  if (stats.totals.pacts === 0) {
    return (
      <p className="empty-note" data-testid="stats-empty">
        Nothing is indexed yet, so there is nothing to count. Numbers appear here after the first pact is opened
        and Studio&apos;s next sync. <a href="/pacts">Browse the ledger</a>
      </p>
    );
  }

  const t = stats.totals;
  const share = returnedShare(stats);

  return (
    <>
      <dl className="totals" data-testid="stats-totals">
        <div className="stat">
          <dt className="field-label">Pacts indexed</dt>
          <dd className="value">{t.pacts.toLocaleString("en-US")}</dd>
          <dd className="stat-note">{t.closed.toLocaleString("en-US")} closed</dd>
        </div>
        <div className="stat">
          <dt className="field-label">Paid to sellers</dt>
          <dd className="value">{formatUsdc(t.paidToSellers)} USDC</dd>
          <dd className="stat-note">after a verdict, or paid directly</dd>
        </div>
        <div className="stat">
          <dt className="field-label">Returned to buyers</dt>
          <dd className="value">{formatUsdc(t.returnedToBuyers)} USDC</dd>
          <dd className="stat-note">
            {share == null ? "nothing has settled yet" : `${share}% of the money that has settled`}
          </dd>
        </div>
        <div className="stat">
          <dt className="field-label">In escrow now</dt>
          <dd className="value">{formatUsdc(t.inEscrowAmount)} USDC</dd>
          <dd className="stat-note">
            {t.inEscrow === 0 ? "no open escrow pacts" : <a href="/release">{t.inEscrow} open {t.inEscrow === 1 ? "pact" : "pacts"}</a>}
          </dd>
        </div>
      </dl>

      <section aria-labelledby="outcomes-title" className="doc-section">
        <h2 id="outcomes-title">Pacts by outcome</h2>
        <div className="ledger-wrap">
          <table className="ledger" data-testid="stats-outcomes">
            <caption className="visually-hidden">Indexed pacts grouped by mode and state, with their share of all pacts.</caption>
            <thead>
              <tr>
                <th scope="col">State</th>
                <th scope="col">Mode</th>
                <th scope="col" className="num">Pacts</th>
                <th scope="col">Share</th>
                <th scope="col" className="num secondary">To sellers</th>
                <th scope="col" className="num secondary">To buyers</th>
              </tr>
            </thead>
            <tbody>
              {stats.outcomes.map((o) => {
                const pct = percent(o.pacts, t.pacts) ?? 0;
                return (
                  <tr key={`${o.mode}:${o.state}`}>
                    <td>
                      <a href={`/pacts?state=${o.state}`}>
                        {/* "In escrow" would be false for a mode that holds no escrow. */}
                        {o.mode !== "escrow" && o.state === "funded" ? "Open, not yet paid" : <StateBadge state={o.state} />}
                      </a>
                    </td>
                    <td>{modeName(o.mode)}</td>
                    <td className="mono num">{o.pacts.toLocaleString("en-US")}</td>
                    <td>
                      <span className="share">
                        <span className="share-bar" style={{ width: `${Math.max(pct, 1)}%` }} aria-hidden="true" />
                        <span className="share-label">{pct}%</span>
                      </span>
                    </td>
                    <td className="mono num secondary">{formatUsdc(o.toSeller)}</td>
                    <td className="mono num secondary">{formatUsdc(o.toBuyer)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      <section aria-labelledby="verdicts-title" className="doc-section">
        <h2 id="verdicts-title">Verdicts</h2>
        {stats.verdicts.total === 0 ? (
          <p className="empty-note" data-testid="stats-no-verdicts">
            No verdict has been recorded on-chain for an indexed pact yet, so there is no approval rate or verdict
            time to show.
          </p>
        ) : (
          <dl className="totals" data-testid="stats-verdicts">
            <div className="stat">
              <dt className="field-label">Verdicts recorded</dt>
              <dd className="value">{stats.verdicts.total.toLocaleString("en-US")}</dd>
              <dd className="stat-note">
                {stats.verdicts.allowed} allowed, {stats.verdicts.denied} denied
              </dd>
            </div>
            <TimingStat label="Median time to a verdict" timing={stats.toVerdict} from="opening" />
            <TimingStat label="Median time to close" timing={stats.toClose} from="opening" />
          </dl>
        )}
      </section>
    </>
  );
}
