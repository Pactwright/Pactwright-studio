/**
 * `/seller/<address>` — one seller's record, from outcomes Studio has indexed: how many pacts closed, how
 * often the buyer got everything back, how verdicts went, and how long closing takes.
 *
 * Rates are shown only from MIN_SAMPLE closed pacts up. Below that the page gives the counts and says why
 * there is no rate, because one refund in three purchases is not a 33% refund rate.
 */
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { TimingStat } from "@/components/TimingStat";
import { AccountLink } from "@/components/TxLink";
import { formatUsdc } from "@/lib/format";
import { SELLER_ADDRESS, sellerName, siteOrigin } from "@/lib/sellers";
import { MIN_SAMPLE, readStats, reputationOf, type Stats } from "@/lib/stats";

export const dynamic = "force-dynamic";

export const metadata = { title: "Seller record — Pactwright Studio" };

export default async function SellerPage({ params }: { params: Promise<{ address: string }> }) {
  const { address } = await params;
  if (!SELLER_ADDRESS.test(address)) notFound();

  let stats: Stats | null = null;
  let name: string | null = null;
  let unavailable = false;
  try {
    [stats, name] = await Promise.all([readStats(address), sellerName(address)]);
  } catch (err) {
    console.error("seller page: index unreadable:", err instanceof Error ? err.message : err);
    unavailable = true;
  }

  const h = await headers();
  const origin = siteOrigin(new Request(`${h.get("x-forwarded-proto") ?? "https"}://${h.get("host") ?? "localhost"}/`));

  return (
    <main className="shell">
      <article className="panel panel--head board">
        <span className="field-label">Seller record</span>
        <h1 className={name ? undefined : "id-heading"}>{name ?? address}</h1>
        <p className="prose wrap-anywhere">
          Account <AccountLink address={address} truncate={false} />
          {name ? "" : " · not registered with Studio, so it has no name here"}
        </p>
        {unavailable || !stats ? (
          <p className="empty-note" role="alert" data-testid="seller-unavailable">
            This seller&apos;s record can&apos;t be read right now — the database did not answer. Nothing about the seller
            is implied by that. Try again in a minute.
          </p>
        ) : stats.totals.pacts === 0 ? (
          <p className="empty-note" data-testid="seller-empty">
            Studio has not indexed any pact sold by this account. That can mean it has made no sales through
            Pactwright, or that its sales are exact-refund payments Studio cannot see yet.{" "}
            <a href="/pacts">Browse the ledger</a>
          </p>
        ) : (
          <Record address={address} stats={stats} origin={origin} />
        )}
      </article>
    </main>
  );
}

function Record({ address, stats, origin }: { address: string; stats: Stats; origin: string }) {
  const rep = reputationOf(stats);
  const t = stats.totals;
  const badge = `${origin}/badge/${address}`;
  const page = `${origin}/seller/${address}`;

  return (
    <>
      <dl className="totals" data-testid="seller-totals">
        <div className="stat">
          <dt className="field-label">Pacts</dt>
          <dd className="value">{t.pacts.toLocaleString("en-US")}</dd>
          <dd className="stat-note">
            {t.closed} closed, {t.inEscrow} in escrow
          </dd>
        </div>
        <div className="stat">
          <dt className="field-label">Paid to this seller</dt>
          <dd className="value">{formatUsdc(t.paidToSellers)} USDC</dd>
          <dd className="stat-note">{formatUsdc(t.returnedToBuyers)} USDC went back to buyers</dd>
        </div>
        <div className="stat">
          <dt className="field-label">Fully refunded</dt>
          <dd className="value">{rep.fullRefundRate == null ? `${t.fullyReturned} of ${t.closed}` : `${rep.fullRefundRate}%`}</dd>
          <dd className="stat-note">
            {rep.fullRefundRate == null ? "closed pacts where the buyer got everything back" : `${t.fullyReturned} of ${t.closed} closed pacts`}
          </dd>
        </div>
        <div className="stat">
          <dt className="field-label">Verdicts allowed</dt>
          <dd className="value">
            {stats.verdicts.total === 0
              ? "No verdicts"
              : rep.approvalRate == null
                ? `${stats.verdicts.allowed} of ${stats.verdicts.total}`
                : `${rep.approvalRate}%`}
          </dd>
          <dd className="stat-note">
            {stats.verdicts.total === 0
              ? "none recorded on-chain for this seller"
              : `${stats.verdicts.allowed} allowed, ${stats.verdicts.denied} denied`}
          </dd>
        </div>
        <TimingStat label="Median time to close" timing={stats.toClose} from="opening" />
      </dl>

      {rep.rated ? null : (
        <p className="notice" role="note" data-testid="seller-unrated">
          Too few closed pacts for a rate: {t.closed} so far, and Studio shows percentages from {MIN_SAMPLE}. The
          counts above are exact.
        </p>
      )}

      <p className="actions">
        <a href={`/pacts?seller=${address}`}>This seller&apos;s pacts</a> ·{" "}
        <a href={`/seller/${address}/feed.xml`}>Feed of state changes</a>
      </p>

      <section aria-labelledby="badge-title" className="doc-section">
        <h2 id="badge-title">Badge</h2>
        <p className="prose">
          A seller can show this record on its own site. The image is drawn from the same numbers on each request and
          links back here.
        </p>
        <p>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/badge/${address}`} alt="Protected by Pactwright: this seller's record" height={28} data-testid="seller-badge" />
        </p>
        <label htmlFor="badge-snippet" className="field-label">
          HTML to embed
        </label>
        <textarea
          id="badge-snippet"
          className="field mono"
          rows={3}
          readOnly
          spellCheck={false}
          value={`<a href="${page}"><img src="${badge}" alt="Protected by Pactwright" height="28"></a>`}
        />
      </section>
    </>
  );
}
