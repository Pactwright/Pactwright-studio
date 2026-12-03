"use client";

import { useActionState } from "react";
import type { Finding, Level } from "@/lib/doctor";
import { checkSeller } from "./actions";
import { initialDoctorState, type DoctorState } from "./state";

const WORD: Record<Level, string> = { pass: "Pass", fail: "Fix", warn: "Check", skip: "Not checked" };
const INK: Record<Level, string> = { pass: "teal", fail: "red", warn: "amber", skip: "indigo" };

export function DoctorForm() {
  const [state, formAction, pending] = useActionState<DoctorState, FormData>(checkSeller, initialDoctorState);
  const result = state.result;

  return (
    <>
      <form action={formAction} className="lookup" data-testid="doctor-form" aria-busy={pending}>
        <div>
          <label className="field-label" htmlFor="doctor-url">
            Paid route
          </label>
          <input
            id="doctor-url"
            name="url"
            className="field mono"
            type="url"
            inputMode="url"
            placeholder="https://api.example.com/translate?to=pt"
            defaultValue={state.url}
            required
            spellCheck={false}
            autoComplete="off"
            aria-describedby="doctor-help"
          />
        </div>
        <div className="actions">
          <button type="submit" className="cta" disabled={pending}>
            {pending ? "Checking…" : "Check it"}
          </button>
        </div>
      </form>
      <p className="prose release-fine-print" id="doctor-help">
        {pending
          ? "Calling the endpoint the way a buyer's agent would, then its verifier. This takes a few seconds."
          : "Studio makes one unpaid request, reads the terms it gets back, and checks the verifier they name. Nothing is paid."}
      </p>

      {state.error ? (
        <p className="error-note" role="alert" data-testid="doctor-error">
          {state.error}
        </p>
      ) : null}

      {result?.kind === "refused" ? (
        <div className="clock-verdict" data-tone="warning" role="alert" data-testid="doctor-refused">
          <h2 className="status-headline">Not checked</h2>
          <p>{result.message}</p>
        </div>
      ) : null}

      {result?.kind === "report" ? (
        <section aria-labelledby="report-title" data-testid="doctor-report" role="status">
          <div className="clock-verdict" data-tone={result.counts.fail > 0 ? "warning" : "open"}>
            <h2 className="status-headline" id="report-title">
              {result.counts.fail > 0
                ? `${result.counts.fail} ${result.counts.fail === 1 ? "thing" : "things"} to fix`
                : result.counts.warn > 0
                  ? "Ready, with things to check"
                  : "Ready for buyers"}
            </h2>
            <p className="wrap-anywhere">
              {result.url} answered {result.status}. {result.counts.pass} passed, {result.counts.fail} to fix, {result.counts.warn} to check,{" "}
              {result.counts.skip} not checked.
            </p>
          </div>
          <ul className="status-list">
            {[...result.findings].sort(byLevel).map((f) => (
              <FindingRow key={f.id} finding={f} />
            ))}
          </ul>
          <p className="prose release-fine-print">
            Passing every check means a buyer&apos;s agent can read your terms and pay. It does not test that you deliver: only
            a real purchase does that.
          </p>
        </section>
      ) : null}
    </>
  );
}

function FindingRow({ finding }: { finding: Finding }) {
  return (
    <li className="status-row" data-healthy={finding.level !== "fail"} data-level={finding.level}>
      <div className="status-row-head">
        <span className="stamp stamp--small" data-ink={INK[finding.level]}>
          {WORD[finding.level]}
        </span>
        <strong>{finding.title}</strong>
      </div>
      <p className="status-meaning wrap-anywhere">{finding.detail}</p>
      {finding.fix ? <p className="status-meaning">To fix: {finding.fix}</p> : null}
    </li>
  );
}

const ORDER: Record<Level, number> = { fail: 0, warn: 1, skip: 2, pass: 3 };
function byLevel(a: Finding, b: Finding) {
  return ORDER[a.level] - ORDER[b.level];
}
