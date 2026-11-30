import { approxDuration, NOMINAL_LEDGER_SECONDS } from "@/lib/release";
import type { Timing } from "@/lib/stats";

/** A median duration as a tile: the approximate time, with the ledger count and sample size it rests on. */
export function TimingStat({ label, timing, from }: { label: string; timing: Timing; from: string }) {
  return (
    <div className="stat">
      <dt className="field-label">{label}</dt>
      {timing.medianLedgers == null ? (
        <>
          <dd className="value">Not enough data</dd>
          <dd className="stat-note">no pact has both events indexed</dd>
        </>
      ) : (
        <>
          <dd className="value">{approxDuration(timing.medianLedgers * NOMINAL_LEDGER_SECONDS)}</dd>
          <dd className="stat-note">
            {Math.round(timing.medianLedgers).toLocaleString("en-US")} ledgers from {from}, over {timing.sample}{" "}
            {timing.sample === 1 ? "pact" : "pacts"}
          </dd>
        </>
      )}
    </div>
  );
}
