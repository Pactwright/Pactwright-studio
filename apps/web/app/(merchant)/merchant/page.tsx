import { getMerchantDashboardData } from "@/lib/merchant";
import { AccountLink } from "@/components/TxLink";
import { formatUsdc, modeName } from "@/lib/format";
import { MIN_SAMPLE, reputationOf } from "@/lib/stats";

export default async function MerchantDashboardPage({
  searchParams,
}: {
  searchParams?: Promise<{ seller?: string }>;
}) {
  const params = await searchParams;
  // Let database errors bubble to error boundary so 500 is served instead of claiming 0 sellers
  const data = await getMerchantDashboardData(params?.seller);

  if (!data) {
    return (
      <main className="shell">
        <article className="panel">
          <h1>Merchant Dashboard</h1>
          <p className="notice">
            Studio has not indexed a sale yet, and no seller has registered. A seller appears here after its first
            pact, or once it <a href="/merchant/register">registers a name</a>.
          </p>
        </article>
      </main>
    );
  }

  const { seller, allSellers, unknownSeller, stats, resources } = data;
  const t = stats.totals;
  const rep = reputationOf(stats);

  return (
    <main className="shell">
      <article className="panel panel--head">
        <span className="field-label">Merchant Dashboard</span>
        <h1 className={seller.name ? undefined : "id-heading"}>{seller.name ?? seller.address}</h1>
        <p className="prose">
          Seller account <AccountLink address={seller.address} truncate={false} />
          {seller.name ? "" : " · not registered with Studio, so it has no name here"}
        </p>
        {unknownSeller && (
          <p className="notice" role="note">
            Studio has no sale or registration for the account you asked for, so this is the most recent seller instead.
          </p>
        )}
        <p className="actions">
          <a href={`/seller/${seller.address}`}>Public record and badge</a> · <a href={`/pacts?seller=${seller.address}`}>All pacts</a> ·{" "}
          <a href="/doctor">Check an endpoint with the seller doctor</a>
        </p>

        {allSellers.length > 1 && (
          <nav className="chooser" aria-label="Choose a seller">
            <span className="field-label">Other sellers</span>
            {allSellers.map((s) => (
              <a key={s.address} href={`/merchant?seller=${s.address}`} aria-current={s.address === seller.address ? "true" : undefined}>
                {s.name ?? `${s.address.slice(0, 4)}…${s.address.slice(-4)}`}
              </a>
            ))}
          </nav>
        )}

        <section className="totals" aria-label="Totals">
          <div className="stat">
            <span className="field-label">Revenue</span>
            <span className="value">{formatUsdc(t.paidToSellers)} USDC</span>
            <small>Paid out to this seller</small>
          </div>
          <div className="stat">
            <span className="field-label">Pacts</span>
            <span className="value">{t.pacts}</span>
            <small>{t.closed} closed</small>
          </div>
          <div className="stat">
            <span className="field-label">Fully refunded</span>
            <span className="value">{rep.fullRefundRate == null ? t.fullyReturned : `${rep.fullRefundRate}%`}</span>
            <small>
              {t.fullyReturned} of {t.closed} closed
            </small>
          </div>
          <div className="stat">
            <span className="field-label">Denied verdicts</span>
            <span className="value">{stats.verdicts.denied}</span>
            <small>of {stats.verdicts.total} recorded</small>
          </div>
        </section>
        {!rep.rated && t.closed > 0 && (
          <p className="empty-note">Studio shows percentages from {MIN_SAMPLE} closed pacts. Until then these are counts.</p>
        )}

        <section className="doc-section" aria-labelledby="resources-title">
          <h2 id="resources-title">What was sold</h2>
          {resources.length === 0 ? (
            <p className="empty-note">Studio has not indexed a sale by this seller yet.</p>
          ) : (
            <div className="ledger-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th scope="col">Resource</th>
                    <th scope="col">Mode</th>
                    <th scope="col" className="num">Pacts</th>
                    <th scope="col" className="num">Paid to seller (USDC)</th>
                    <th scope="col" className="num">Returned (USDC)</th>
                  </tr>
                </thead>
                <tbody>
                  {resources.map((r) => (
                    <tr key={`${r.mode} ${r.resource_url}`}>
                      <td className={r.resource_url ? "mono wrap" : undefined}>{r.resource_url || "Not recorded on-chain"}</td>
                      <td>{modeName(r.mode)}</td>
                      <td className="mono num">{r.pacts}</td>
                      <td className="mono num">{formatUsdc(r.to_seller)}</td>
                      <td className="mono num">{formatUsdc(r.to_buyer)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </article>
    </main>
  );
}
