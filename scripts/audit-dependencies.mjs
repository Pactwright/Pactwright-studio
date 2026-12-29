#!/usr/bin/env node
/**
 * Fails when an installed package has a published high or critical advisory. ROADMAP S-44, studio#173.
 *
 * It runs `pnpm audit --audit-level=high` and judges the answer. If the advisory service doesn't answer,
 * nothing is known about the packages: the run says so and passes, because an outage there is no reason to
 * stop every pull request. Any other error fails.
 */
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";

/**
 * Advisories accepted for a while because no fixed version exists. Each one needs its `id` ("GHSA-…"), a
 * `reason`, and `until` ("YYYY-MM-DD"), the last day it is accepted. After that it fails again.
 */
export const ACCEPTED = [];

const SERVICE_DOWN =
  /^(ERR_PNPM_AUDIT_BAD_RESPONSE|ERR_SOCKET_TIMEOUT|ECONNREFUSED|ECONNRESET|EHOSTUNREACH|ENETUNREACH|ENOTFOUND|EAI_AGAIN|EPIPE|ETIMEDOUT)$/;

/** `request-timeout` has no code, and an answer that isn't JSON comes from something else than the service. */
const NO_ANSWER = /network timeout|is not valid JSON/;

/**
 * Judges what `pnpm audit --json` printed. `today` is "YYYY-MM-DD".
 * @returns {{ ok: boolean, lines: string[] }}
 */
export function judge(output, accepted, today) {
  for (const { id, reason, until } of accepted) {
    if (!id || !reason?.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(until ?? "")) {
      return { ok: false, lines: [`::error::The accepted advisory ${id ?? "without an id"} needs a reason and an end date (YYYY-MM-DD).`] };
    }
  }

  let report;
  try {
    report = JSON.parse(output);
  } catch {
    return { ok: false, lines: [`::error::pnpm audit printed no report: ${output.trim().slice(0, 300) || "nothing"}`] };
  }
  if (report.error || !report.advisories) {
    const { code = "unknown error", message = "no advisories in the report" } = report.error ?? {};
    return SERVICE_DOWN.test(code) || NO_ANSWER.test(message)
      ? { ok: true, lines: [`::warning::The advisory service did not answer, so the packages were NOT checked: ${message}`] }
      : { ok: false, lines: [`::error::pnpm audit failed (${code}): ${message}`] };
  }

  const serious = Object.values(report.advisories).filter((a) => a.severity === "high" || a.severity === "critical");
  const lines = [];
  let ok = true;
  for (const advisory of serious) {
    const { github_advisory_id: id, module_name: name, severity, title, patched_versions: fixed, findings } = advisory;
    const versions = findings.map((f) => f.version).join(", ");
    const what = `${severity}: ${name} ${versions}: ${title} (https://github.com/advisories/${id})`;
    const entry = accepted.find((a) => a.id === id);
    if (entry && today <= entry.until) {
      lines.push(`::notice::Accepted until ${entry.until}, ${what}. Reason: ${entry.reason}`);
      continue;
    }
    ok = false;
    const expired = entry ? ` It was accepted until ${entry.until}.` : "";
    lines.push(`::error::${what}. Fixed in ${fixed}, comes in through ${findings.flatMap((f) => f.paths).join(", ")}.${expired}`);
  }
  for (const { id } of accepted) {
    if (!serious.some((a) => a.github_advisory_id === id)) {
      lines.push(`::warning::${id} is accepted, but no installed package has it any more. Remove it from the list.`);
    }
  }
  if (serious.length === 0) lines.push("No installed package has a high or critical advisory.");
  return { ok, lines };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const run = spawnSync("pnpm", ["audit", "--audit-level=high", "--json"], {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    env: { npm_config_fetch_timeout: "20000", npm_config_fetch_retries: "1", ...process.env },
  });
  if (run.error) throw run.error;
  const { ok, lines } = judge(run.stdout, ACCEPTED, new Date().toISOString().slice(0, 10));
  console.log(lines.join("\n"));
  process.exitCode = ok ? 0 : 1;
}
