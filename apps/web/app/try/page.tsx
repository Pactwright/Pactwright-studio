import Link from "next/link";
/**
 * `/try` — open a real pact from the browser, with Studio's demo account as the buyer. ADR-023.
 *
 * The page is honest about what a demo pact is: real money (test USDC) really locked by the real contract,
 * and nothing bought. It exists to show the part a simulator cannot: the transaction, the deadlines
 * counting down on-chain, and the release that returns the money.
 */
import { AccountLink } from "@/components/TxLink";
import { formatUsdc } from "@/lib/format";
import { DEMO_CAP_USDC, DEMO_SETTLE_LEDGERS, DEMO_VERDICT_LEDGERS, demoConfig, demoStatus, type DemoStatus } from "@/lib/demo";
import { approxDuration, NOMINAL_LEDGER_SECONDS } from "@/lib/release";
import { fromStroops } from "@/lib/stats";
import { TryForm } from "./try-form";

export const dynamic = "force-dynamic";

export const metadata = { title: "Try a pact — Pactwright Studio" };

export default async function TryPage() {
  const config = demoConfig();
  // Read here, not in a nested async component, so the page is one await and one render.
  const status = config.kind === "ready" ? await demoStatus(config) : null;

  return (
    <main className="shell">
      <article className="panel panel--head board">
        <h1>Try a pact</h1>
        <p className="prose">
          Open a real pact on the test network without a wallet. Studio&apos;s demo account locks {DEMO_CAP_USDC} test
          USDC in the contract, and you can watch what the contract does with it.
        </p>

        {config.kind === "off" ? (
          <p className="empty-note" data-testid="try-off">
            The playground isn&apos;t set up on this Studio: it needs a funded demo account, and none is configured. You
            can still see how a pact settles in the <Link href="/#simulator">simulator</Link>, or browse real ones in the{" "}
            <Link href="/pacts">ledger</Link>.
          </p>
        ) : config.kind === "refused" ? (
          <p className="empty-note" role="alert" data-testid="try-refused">
            {config.reason} The <Link href="/#simulator">simulator</Link> works without it.
          </p>
        ) : (
          <Ready status={status!} />
        )}

        <section aria-labelledby="what-title" className="doc-section">
          <h2 id="what-title">What happens</h2>
          <ol className="prose">
            <li>The demo account opens a pact for {DEMO_CAP_USDC} USDC. The money leaves it and sits in the contract.</li>
            <li>
              Nothing is delivered and no verifier is asked, so no verdict arrives. The verdict deadline is{" "}
              {DEMO_VERDICT_LEDGERS} ledgers away ({approxDuration(DEMO_VERDICT_LEDGERS * NOMINAL_LEDGER_SECONDS)}), the settle
              deadline {DEMO_SETTLE_LEDGERS}.
            </li>
            <li>
              After the verdict deadline the contract lets anyone return the money to the buyer. The pact page says when,
              and the <a href="/release">release board</a> lists it.
            </li>
          </ol>
          <p className="prose">
            A real purchase differs in one way: a seller delivers, a verifier judges the delivery against a condition
            frozen before payment, and the verdict decides how much the seller is paid.
          </p>
        </section>
      </article>
    </main>
  );
}

function Ready({ status }: { status: DemoStatus }) {
  const disabledReason =
    status.balanceStroops == null
      ? null
      : status.affordable === 0
        ? "The demo account has no test USDC free right now: it is all locked in pacts other visitors opened. Each one frees up when its deadline passes and someone releases it from the release board."
        : null;

  return (
    <>
      <dl className="totals" data-testid="try-status">
        <div className="stat">
          <dt className="field-label">Demo account</dt>
          <dd className="value">
            <AccountLink address={status.buyer} />
          </dd>
          <dd className="stat-note">the buyer in every demo pact</dd>
        </div>
        <div className="stat">
          <dt className="field-label">Free to lock</dt>
          <dd className="value">{status.balanceStroops == null ? "Unknown" : `${formatUsdc(fromStroops(status.balanceStroops))} USDC`}</dd>
          <dd className="stat-note">
            {status.balanceStroops == null
              ? "the balance couldn't be read just now"
              : `enough for ${status.affordable} more demo ${status.affordable === 1 ? "pact" : "pacts"}`}
          </dd>
        </div>
        <div className="stat">
          <dt className="field-label">Named seller</dt>
          <dd className="value">
            <AccountLink address={status.seller} />
          </dd>
          <dd className="stat-note">receives nothing: no verdict, no payment</dd>
        </div>
      </dl>
      <TryForm amount={DEMO_CAP_USDC} disabledReason={disabledReason} />
    </>
  );
}
