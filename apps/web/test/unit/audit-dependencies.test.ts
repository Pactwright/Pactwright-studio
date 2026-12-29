/** S-44, studio#173: what the audit step in `pr-malware-guard.yml` lets through, and what it doesn't. */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACCEPTED, judge } from "../../../../scripts/audit-dependencies.mjs";

const TODAY = "2027-01-15";

function advisory(severity: string, id = "GHSA-aaaa-bbbb-cccc") {
  return {
    github_advisory_id: id,
    module_name: "some-package",
    severity,
    title: "Something bad",
    patched_versions: ">=2.0.0",
    findings: [{ version: "1.0.0", paths: ["apps__web>parent>some-package"] }],
  };
}
const report = (...advisories: ReturnType<typeof advisory>[]) =>
  JSON.stringify({ advisories: Object.fromEntries(advisories.map((a, i) => [i, a])) });
const pnpmError = (code: string, message = "it broke") => JSON.stringify({ error: { code, message } });

describe("S-44 the audit step", () => {
  it("fails on a high or critical advisory, and names the package, the fix and where it comes from", () => {
    for (const severity of ["high", "critical"]) {
      const { ok, lines } = judge(report(advisory(severity)), [], TODAY);
      expect(ok).toBe(false);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain(`::error::${severity}: some-package 1.0.0`);
      expect(lines[0]).toContain("GHSA-aaaa-bbbb-cccc");
      expect(lines[0]).toContain("Fixed in >=2.0.0, comes in through apps__web>parent>some-package");
    }
  });

  it("passes when there is nothing, or nothing serious", () => {
    expect(judge(report(), [], TODAY).ok).toBe(true);
    expect(judge(report(advisory("moderate"), advisory("low")), [], TODAY).ok).toBe(true);
  });

  it("accepts a listed advisory through its last day, and fails again after it", () => {
    const accepted = [{ id: "GHSA-aaaa-bbbb-cccc", reason: "no fixed version yet", until: TODAY }];
    const during = judge(report(advisory("high")), accepted, TODAY);
    expect(during.ok).toBe(true);
    expect(during.lines[0]).toContain("no fixed version yet");

    const after = judge(report(advisory("high")), accepted, "2027-01-16");
    expect(after.ok).toBe(false);
    expect(after.lines[0]).toContain("It was accepted until 2027-01-15.");
  });

  it("accepts only the advisory that is listed, and points out an entry that has become useless", () => {
    const accepted = [{ id: "GHSA-aaaa-bbbb-cccc", reason: "no fixed version yet", until: TODAY }];
    const { ok, lines } = judge(report(advisory("high", "GHSA-dddd-eeee-ffff")), accepted, TODAY);
    expect(ok).toBe(false);
    expect(lines.join("\n")).toContain("::warning::GHSA-aaaa-bbbb-cccc is accepted, but no installed package has it");
  });

  it("refuses an entry without a reason or an end date", () => {
    for (const entry of [
      { id: "GHSA-aaaa-bbbb-cccc", until: TODAY },
      { id: "GHSA-aaaa-bbbb-cccc", reason: " ", until: TODAY },
      { id: "GHSA-aaaa-bbbb-cccc", reason: "no fixed version yet" },
      { id: "GHSA-aaaa-bbbb-cccc", reason: "no fixed version yet", until: "next year" },
    ]) {
      const { ok, lines } = judge(report(), [entry], TODAY);
      expect(ok).toBe(false);
      expect(lines[0]).toContain("needs a reason and an end date");
    }
  });

  it("passes with a warning when the advisory service doesn't answer", () => {
    for (const output of [
      pnpmError("ERR_PNPM_AUDIT_BAD_RESPONSE", "responded with 500"),
      pnpmError("ECONNREFUSED"),
      pnpmError("ENOTFOUND"),
      pnpmError("pnpm", `Unexpected token '<', "<html>" is not valid JSON`),
    ]) {
      const { ok, lines } = judge(output, [], TODAY);
      expect(ok).toBe(true);
      expect(lines[0]).toContain("::warning::");
      expect(lines[0]).toContain("NOT checked");
    }
  });

  it("fails on any other error, and on output it doesn't know", () => {
    for (const output of [pnpmError("ERR_PNPM_AUDIT_NO_LOCKFILE"), "", "not json", "{}"]) {
      expect(judge(output, [], TODAY).ok).toBe(false);
    }
  });

  it("holds only complete entries, and CI runs it after the frozen install", () => {
    expect(judge(report(), ACCEPTED, "2000-01-01").ok).toBe(true);
    const guard = readFileSync(new URL("../../../../.github/workflows/pr-malware-guard.yml", import.meta.url), "utf8");
    expect(guard.indexOf("run: node scripts/audit-dependencies.mjs")).toBeGreaterThan(
      guard.indexOf("run: pnpm install --frozen-lockfile"),
    );
  });
});
