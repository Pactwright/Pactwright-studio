import { getPrincipalDashboardData } from "@/lib/principal";
import { AccountLink } from "@/components/TxLink";
import { StateBadge } from "@/components/StateBadge";
import { formatUsdc, modeName } from "@/lib/format";

export default async function PrincipalViewPage({
  searchParams,
}: {
  searchParams?: Promise<{ principal?: string }>;
}) {
  const params = await searchParams;
  // Let database errors bubble to error boundary so 500 is served instead of claiming 0 principals
  const data = await getPrincipalDashboardData(params?.principal);

  if (!data) {
    return (
      <main className="shell">
        <article className="panel">
          <h1>Principal View</h1>
          <p className="notice">
            Studio has not indexed a purchase yet. A buyer appears here after its first pact.
          </p>
        </article>
      </main>
    );
  }

  const { principal, allPrincipals, unknownPrincipal, agents, budgets, livePacts, metrics } = data;

  return (
    <main className="shell">
      <article className="panel panel--head">
        <span className="field-label">Principal View</span>
        <h1 className="id-heading">{principal}</h1>
        <p className="prose">What this account and its agents have spent through Pactwright, and the pacts open right now.</p>
        {unknownPrincipal && (
          <p className="notice" role="note">
            Studio has no purchase or agent for the account you asked for, so this is the most recent buyer instead.
          </p>
        )}
        <p className="actions">
          <a href={`/statement/${principal}`}>Download a statement (CSV)</a> ·{" "}
          <a href={`/statement/${principal}?format=json`}>as JSON</a>
        </p>

        {allPrincipals.length > 1 && (
          <nav className="chooser" aria-label="Choose a principal">
            <span className="field-label">Other principals</span>
            {allPrincipals.map((p) => (
              <a key={p} href={`/principal?principal=${p}`} className="mono" aria-current={p === principal ? "true" : undefined}>
                {p.slice(0, 4)}…{p.slice(-4)}
              </a>
            ))}
          </nav>
        )}

        <section className="totals" aria-label="Totals">
          <div className="stat">
            <span className="field-label">Paid to sellers</span>
            <span className="value">{formatUsdc(metrics.paidToSellers)} USDC</span>
            <small>Across {metrics.pacts} {metrics.pacts === 1 ? "pact" : "pacts"}</small>
          </div>
          <div className="stat">
            <span className="field-label">Returned</span>
            <span className="value">{formatUsdc(metrics.returned)} USDC</span>
            <small>Sent back to the buyer</small>
          </div>
          <div className="stat">
            <span className="field-label">In escrow</span>
            <span className="value">{formatUsdc(metrics.inEscrow)} USDC</span>
            <small>Held by the contract now</small>
          </div>
          <div className="stat">
            <span className="field-label">Open pacts</span>
            <span className="value">{metrics.openPacts}</span>
            <small>Not yet finished on-chain</small>
          </div>
        </section>

        <section className="doc-section" aria-labelledby="agents-title">
          <h2 id="agents-title">Spending by account</h2>
          <div className="ledger-wrap">
            <table className="ledger">
              <thead>
                <tr>
                  <th scope="col">Account</th>
                  <th scope="col">Name</th>
                  <th scope="col" className="num">Pacts</th>
                  <th scope="col" className="num">Paid (USDC)</th>
                  <th scope="col" className="num">Returned (USDC)</th>
                  <th scope="col" className="num">In escrow (USDC)</th>
                </tr>
              </thead>
              <tbody>
                {agents.map((a) => (
                  <tr key={a.address}>
                    <td className="mono">
                      <AccountLink address={a.address} />
                    </td>
                    <td>{a.label ?? "Unnamed"}</td>
                    <td className="mono num">{a.pacts}</td>
                    <td className="mono num">{formatUsdc(a.to_seller)}</td>
                    <td className="mono num">{formatUsdc(a.to_buyer)}</td>
                    <td className="mono num">{formatUsdc(a.in_escrow)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {budgets.length > 0 && (
          <section className="doc-section" aria-labelledby="budgets-title">
            <h2 id="budgets-title">Agent budgets</h2>
            <div className="ledger-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th scope="col">Agent</th>
                    <th scope="col">Name</th>
                    <th scope="col" className="num">Amount</th>
                    <th scope="col">Asset</th>
                    <th scope="col">Status</th>
                    <th scope="col">Approval</th>
                  </tr>
                </thead>
                <tbody>
                  {budgets.map((b) => {
                    const agent = agents.find((a) => a.address === b.agent);
                    return (
                      <tr key={b.id}>
                        <td className="mono">
                          <AccountLink address={b.agent} />
                        </td>
                        <td>{agent?.label ?? "Unnamed"}</td>
                        <td className="mono num">{formatUsdc(b.amount)}</td>
                        <td className="mono">{b.asset}</td>
                        <td>
                          <span className="stamp stamp--small" data-ink={b.status === "funded" ? "teal" : "indigo"}>
                            {b.status === "funded" ? "Funded" : "Not funded"}
                          </span>
                        </td>
                        <td>{b.gate}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        <section className="doc-section" aria-labelledby="open-title">
          <h2 id="open-title">Open pacts</h2>
          {livePacts.length === 0 ? (
            <p className="empty-note">No pacts are open right now.</p>
          ) : (
            <div className="ledger-wrap">
              <table className="ledger">
                <thead>
                  <tr>
                    <th scope="col">Pact</th>
                    <th scope="col">State</th>
                    <th scope="col">Mode</th>
                    <th scope="col" className="num">Cap (USDC)</th>
                    <th scope="col">Seller</th>
                  </tr>
                </thead>
                <tbody>
                  {livePacts.map((p) => (
                    <tr key={p.pact_id}>
                      <td className="mono">
                        <a href={`/pact/${p.pact_id}`}>
                          {p.pact_id.slice(0, 8)}…{p.pact_id.slice(-6)}
                        </a>
                      </td>
                      <td>
                        <StateBadge state={p.state} />
                      </td>
                      <td>{modeName(p.mode)}</td>
                      <td className="mono num">{formatUsdc(p.cap)}</td>
                      <td className="mono">
                        <AccountLink address={p.seller} />
                      </td>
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
