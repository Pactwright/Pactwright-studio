/**
 * Ops health & alerts probe: all four XC-03 signals, each measured from its own source. ROADMAP XC-03, S-10.
 *
 * Nothing else sends alerts, so something has to open this address: `studio-health.yml` does (S-43).
 */
import { evaluateSystemHealth } from "@/lib/ops/monitoring";
import { liveOpsHealthDeps, measureOpsHealth } from "@/lib/ops/measure";
import { alertOnce, recordProbeHistory } from "@/lib/ops/history";
import { deliverAlertWebhook } from "@/lib/ops/webhook";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  let measured;
  try {
    measured = await measureOpsHealth(liveOpsHealthDeps());
  } catch (err) {
    // Only a deployment that cannot be configured at all gets here; a source that is merely
    // unreachable is reported as one failing probe among the ones that did run.
    console.error("Health measurement failed:", err);
    return Response.json(
      { healthy: false, probes: [], alerts: ["CRITICAL: health could not be measured"] },
      { status: 503 }
    );
  }

  const report = evaluateSystemHealth(measured.metrics, measured.unmeasured);

  // Record probe history and enrich with unhealthySince & alertCount (ROADMAP XC-03, S-10, #47)
  let enrichedProbes = report.probes;
  try {
    enrichedProbes = await recordProbeHistory(report.probes);
  } catch (dbErr) {
    console.error("Failed to record probe history in db:", dbErr);
  }

  if (!process.env.OPS_ALERT_WEBHOOK?.trim()) {
    console.warn("OPS_ALERT_WEBHOOK is not set, so a failing check alerts nobody.");
  }

  // One alert when a signal begins to fail, tried at every check until it arrives (ROADMAP XC-03, S-43, #45)
  if (!report.healthy) {
    const failing = report.probes.filter((p) => !p.ok).map((p) => p.name);
    const sent = await alertOnce(failing, () =>
      deliverAlertWebhook({
        service: "pactwright-studio",
        healthy: report.healthy,
        alerts: report.alerts,
        probes: enrichedProbes,
        timestamp: new Date().toISOString(),
      })
    );
    if (sent && !sent.delivered && sent.attempts > 0) {
      console.error(`Alert not delivered after ${sent.attempts} attempts (${sent.error}). The next check tries again.`);
    }
  }

  return Response.json(
    { ...report, probes: enrichedProbes, metrics: measured.metrics },
    { status: report.healthy ? 200 : 503 }
  );
}
