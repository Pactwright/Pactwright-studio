/**
 * #60: sync and anchor must not share a lock, and a sync run must not outlive the tick that made it.
 *
 * `.github/workflows/studio-cron.yml` had one job holding one `concurrency.group: studio-cron` with
 * `cancel-in-progress: false` and a 10-minute ceiling, and its curl could burn ~9 minutes of that on
 * retries. Measured over the 56 scheduled runs of the 6.74 days to 2026-11-05 that cost Studio no
 * cadence -- nothing was cancelled or skipped, and GitHub's own scheduler delivered only 8.3 of the 312
 * daily ticks -- but the shared lock kept an hourly anchor able to sit on the sync path, which is the
 * failure this file can actually control. These tests keep the two locks apart.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const readWorkflow = (file: string) =>
  readFileSync(new URL(`../../../../.github/workflows/${file}`, import.meta.url), "utf8");

const workflow = readWorkflow("studio-cron.yml");

/** The body of one job, taken by its indentation under `jobs:`. */
function jobBody(name: string): string {
  const start = new RegExp(`^  ${name}:$`, "m").exec(workflow);
  if (!start) return "";
  const rest = workflow.slice(start.index + start[0].length);
  const next = /^ {2}\S/m.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

describe("#60 studio-cron drives sync and anchor independently", () => {
  it("has no job-level lock shared by the whole workflow", () => {
    // A `concurrency:` at column 0 applies to every job in the file, which is the thing that made
    // anchoring able to starve indexing.
    expect(workflow).not.toMatch(/^concurrency:/m);
    expect(workflow).not.toMatch(/^\s*group:\s*studio-cron\s*$/m);
  });

  it("gives each job its own group", () => {
    for (const job of ["sync", "anchor"]) {
      expect(jobBody(job), `job ${job} is missing`).toContain(`group: studio-cron-${job}`);
    }
    expect(jobBody("sync")).not.toContain("studio-cron-anchor");
    expect(jobBody("anchor")).not.toContain("studio-cron-sync");
  });

  it("bounds a sync run inside the tick that scheduled it", () => {
    const timeout = /^ {4}timeout-minutes:\s*(\d+)/m.exec(jobBody("sync"));
    expect(timeout, "the sync job has no timeout").not.toBeNull();
    // 5 minutes is the ask; anything at or above it can hold the lock across the next tick.
    expect(Number(timeout![1])).toBeLessThan(5);
  });

  it("anchors after the sync that feeds it, on the hourly tick only", () => {
    const anchor = jobBody("anchor");
    expect(anchor).toMatch(/^ {4}needs:\s*sync$/m);
    expect(anchor).toContain("if: always()");
    // `always()` is what keeps the backlog draining when the sync before it failed; the schedule test
    // is what keeps this off the 5-minute ticks, where there is nothing new to anchor.
    expect(anchor).toContain("'7 * * * *'");
  });

  it("calls both protected routes with the bearer secret and never echoes its value", () => {
    expect(jobBody("sync")).toContain('-H "Authorization: Bearer $CRON_SECRET" "$STUDIO_URL/api/sync"');
    expect(jobBody("anchor")).toContain('-H "Authorization: Bearer $CRON_SECRET" "$STUDIO_URL/api/anchor"');
    // Naming a missing variable in ::error:: is the point of the config check; printing what it holds
    // would put the token in a log anyone with Actions read can open.
    expect(workflow).not.toMatch(/echo[^\n]*\$\{?(CRON_SECRET|STUDIO_URL)\b/);
  });
});

describe("ADR-024 the keeper runs hourly, after anchoring, under its own lock", () => {
  it("has its own job and group, runs on the hourly tick even when anchoring failed, and does not retry", () => {
    const body = jobBody("keeper");
    expect(body).toContain("group: studio-cron-keeper");
    expect(body).toContain("needs: anchor");
    expect(body).toContain("always() && github.event.schedule == '7 * * * *'");
    expect(body).toContain("/api/keeper");
    expect(body).not.toContain("--retry");
  });
});

describe("S-31 webhooks go out after every sync, under their own lock", () => {
  it("has its own job and group, runs after sync even when it failed, stays inside the tick, and does not retry", () => {
    const body = jobBody("webhooks");
    expect(body).toContain("group: studio-cron-webhooks");
    expect(body).toContain("needs: sync");
    expect(body).toContain("always()");
    expect(body).toContain("/api/webhooks/deliver");
    expect(body).not.toContain("--retry");
    expect(Number(/^ {4}timeout-minutes:\s*(\d+)/m.exec(body)![1])).toBeLessThan(5);
  });
});

describe("ADR-026 exact-refund pacts are indexed after every sync, under their own lock", () => {
  it("has its own job and group, runs after sync even when it failed, stays inside the tick, and does not retry", () => {
    const body = jobBody("exact-pacts");
    expect(body).toContain("group: studio-cron-exact-pacts");
    expect(body).toContain("needs: sync");
    expect(body).toContain("always()");
    expect(body).toContain("/api/exact-pacts");
    expect(body).not.toContain("--retry");
    expect(Number(/^ {4}timeout-minutes:\s*(\d+)/m.exec(body)![1])).toBeLessThan(5);
  });
});

describe("a failed call says why", () => {
  it("prints the route's error body in every job, not just the status code", () => {
    const calls = workflow.match(/^\s*curl .*$/gm) ?? [];
    expect(calls).toHaveLength(5);
    for (const call of calls) expect(call).toContain("--fail-with-body");
  });
});

describe("S-43 studio-cron can be started by hand", () => {
  it("offers the two jobs its conditions ask about, and starts nothing else", () => {
    const trigger = workflow.slice(workflow.indexOf("  workflow_dispatch:"), workflow.indexOf("\npermissions:"));
    expect(trigger.match(/^ {10}- (\S+)$/gm)?.map((line) => line.trim())).toEqual(["- sync", "- anchor"]);
    expect(jobBody("sync")).toContain("github.event.inputs.job != 'anchor'");
    expect(jobBody("anchor")).toContain("github.event.inputs.job != 'sync'");
    expect(jobBody("keeper")).toContain("if: always() && github.event.schedule == '7 * * * *'");
    for (const job of ["webhooks", "exact-pacts"]) {
      expect(jobBody(job)).toContain("github.event_name != 'workflow_dispatch'");
    }
  });
});

describe("S-43 the health check is opened on a schedule", () => {
  const health = readWorkflow("studio-health.yml");

  it("asks for one run an hour and can be started by hand", () => {
    expect(health.match(/- cron: "(.*)"/g)).toHaveLength(1);
    expect(health).toMatch(/- cron: "\d+ \* \* \* \*"/);
    expect(health).toMatch(/^ {2}workflow_dispatch:$/m);
  });

  it("fails when Studio is unhealthy or doesn't answer, and asks only once", () => {
    const call = health.match(/^\s*curl .*$/m)![0];
    expect(call).toContain('"$STUDIO_URL/api/ops/health"');
    expect(call).toContain("--fail-with-body");
    // 503 is the answer for "unhealthy", and --retry would run the whole check again for it.
    expect(call).not.toContain("--retry");
    expect(call).not.toContain("||");
    expect(health).not.toContain("continue-on-error");
    expect(health).toContain('test -n "$STUDIO_URL" ||');
  });

  it("gets no more than it needs", () => {
    expect(health).toMatch(/^permissions:\n {2}contents: read$/m);
    expect(health.match(/secrets\.\w+/g)).toEqual(["secrets.STUDIO_URL"]);
  });
});
