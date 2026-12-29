/**
 * S-43, studio#172: an alert is sent again until it has arrived, and then the signal is quiet until it has
 * recovered and fails again.
 *
 * The health route runs as it is, against an in-memory `ops_probe_runs`. Only the measurements and the
 * webhook's answers are made up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ db: vi.fn() }));
vi.mock("@/lib/ops/measure", () => ({ liveOpsHealthDeps: vi.fn(), measureOpsHealth: vi.fn() }));

import { GET } from "@/app/api/ops/health/route";
import { db } from "@/lib/db";
import { ALERT_LOCK_KEY } from "@/lib/ops/history";
import { measureOpsHealth } from "@/lib/ops/measure";

interface Run {
  signal: string;
  healthy: boolean;
  at: number;
  delivered: boolean;
}

/** `ops_probe_runs` and the advisory lock, for the statements `lib/ops/history.ts` sends. */
class ProbeTable {
  runs: Run[] = [];
  lockedBy: object | null = null;
  down = false;
  failMarking = false;
  private clock = 0;

  /** The failing runs since the signal last passed. */
  private streak(signal: string): Run[] {
    const own = this.runs.filter((r) => r.signal === signal);
    return own.slice(own.findLastIndex((r) => r.healthy) + 1);
  }

  async connect() {
    if (this.down) throw new Error("connection refused");
    const client = {
      query: async (sql: string, params: unknown[] = []) => this.answer(client, sql, params),
      release: () => {},
    };
    return client;
  }

  private answer(client: object, sql: string, params: unknown[]): { rows: unknown[] } {
    if (sql === "BEGIN") return { rows: [] };
    if (sql === "COMMIT" || sql === "ROLLBACK") {
      if (this.lockedBy === client) this.lockedBy = null;
      return { rows: [] };
    }
    if (sql.startsWith("INSERT INTO ops_probe_runs")) {
      this.runs.push({ signal: params[0] as string, healthy: params[3] as boolean, at: ++this.clock, delivered: false });
      return { rows: [] };
    }
    if (sql.startsWith("SELECT recorded_at FROM ops_probe_runs")) {
      const last = this.runs.findLast((r) => r.signal === params[0] && r.healthy);
      return { rows: last ? [{ recorded_at: new Date(last.at) }] : [] };
    }
    if (sql.startsWith("SELECT MIN(recorded_at)")) {
      const streak = this.streak(params[0] as string);
      return { rows: [{ first_unhealthy: new Date(streak[0].at), alert_count: String(streak.length) }] };
    }
    if (sql.startsWith("SELECT pg_try_advisory_xact_lock")) {
      expect(params).toEqual([ALERT_LOCK_KEY]);
      const acquired = this.lockedBy === null || this.lockedBy === client;
      if (acquired) this.lockedBy = client;
      return { rows: [{ acquired }] };
    }
    if (sql.startsWith("SELECT DISTINCT r.signal")) {
      const told = (params[0] as string[]).filter((signal) => this.streak(signal).some((r) => r.delivered));
      return { rows: told.map((signal) => ({ signal })) };
    }
    if (sql.startsWith("UPDATE ops_probe_runs r SET alert_delivered_at")) {
      if (this.failMarking) throw new Error("connection lost");
      for (const signal of params[0] as string[]) for (const run of this.streak(signal)) run.delivered = true;
      return { rows: [] };
    }
    throw new Error(`ProbeTable: unhandled statement: ${sql}`);
  }
}

const HEALTHY = {
  sponsorBalanceXlm: 100,
  indexerLagLedgers: 10,
  rpcRetentionLedgers: 120960,
  pendingCertificatesCount: 0,
  verifierTotalRequests: 10,
  verifierErrorRequests: 0,
};
const LOW_BALANCE = { sponsorBalanceXlm: 1 };
const MANY_ERRORS = { verifierErrorRequests: 9 };

const URL = "https://hooks.example.com/services/secret-part";
const webhook = vi.fn<typeof fetch>();
const answer = (status: number) => webhook.mockImplementation(async () => new Response(null, { status }));
/** The alerts of every message sent, without the attempts one delivery repeats. */
const sentAlerts = () => webhook.mock.calls.map(([, init]) => (JSON.parse(init!.body as string) as { alerts: string[] }).alerts);

async function check(metrics: Partial<typeof HEALTHY> = {}): Promise<number> {
  vi.mocked(measureOpsHealth).mockResolvedValue({ metrics: { ...HEALTHY, ...metrics }, unmeasured: [] });
  return (await GET()).status;
}

let table: ProbeTable;
let log: ReturnType<typeof vi.spyOn>;
let warnings: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  table = new ProbeTable();
  vi.mocked(db).mockReturnValue(table as unknown as ReturnType<typeof db>);
  webhook.mockReset();
  answer(200);
  vi.stubGlobal("fetch", webhook);
  vi.stubEnv("OPS_ALERT_WEBHOOK", URL);
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("S-43 an alert is sent until it has arrived, and then once is enough", () => {
  it("alerts when a signal begins to fail, and not again while it goes on", async () => {
    expect(await check()).toBe(200);
    expect(webhook).not.toHaveBeenCalled();

    for (let i = 0; i < 4; i++) expect(await check(LOW_BALANCE)).toBe(503);
    expect(webhook).toHaveBeenCalledTimes(1);
    expect(sentAlerts()[0]).toEqual([expect.stringContaining("Sponsor account balance is low")]);
    expect(log).not.toHaveBeenCalled();
  });

  it("tries an alert that did not arrive again at the next check, until it does", async () => {
    answer(500);
    await check(LOW_BALANCE);
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(6); // three attempts for each check
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0][0]).toContain("Alert not delivered after 3 attempts (Webhook endpoint returned HTTP 500)");

    answer(204);
    await check(LOW_BALANCE);
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(7);
  });

  it("alerts again for a second signal, and for one that recovered and fails again", async () => {
    await check(LOW_BALANCE);
    await check({ ...LOW_BALANCE, ...MANY_ERRORS });
    await check({ ...LOW_BALANCE, ...MANY_ERRORS });
    expect(webhook).toHaveBeenCalledTimes(2);
    expect(sentAlerts()[1]).toHaveLength(2);

    // One of the two recovers: nothing new. Then it fails again.
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(2);
    await check({ ...LOW_BALANCE, ...MANY_ERRORS });
    expect(webhook).toHaveBeenCalledTimes(3);
  });

  it("sends one alert when several checks run at once", async () => {
    await Promise.all(Array.from({ length: 5 }, () => check(LOW_BALANCE)));
    expect(webhook).toHaveBeenCalledTimes(1);
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(1);
  });

  it("alerts at every check while the database is down, because nothing is remembered then", async () => {
    table.down = true;
    expect(await check(LOW_BALANCE)).toBe(503);
    expect(await check(LOW_BALANCE)).toBe(503);
    expect(webhook).toHaveBeenCalledTimes(2);
  });

  it("does not send twice in one check when only the marking fails", async () => {
    table.failMarking = true;
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(1);
    expect(table.lockedBy).toBeNull();

    table.failMarking = false;
    await check(LOW_BALANCE);
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(2);
  });

  it("says in the log that no webhook is set, and alerts once there is one", async () => {
    vi.stubEnv("OPS_ALERT_WEBHOOK", "");
    await check();
    await check(LOW_BALANCE);
    expect(webhook).not.toHaveBeenCalled();
    expect(warnings.mock.calls.map((call: unknown[]) => call[0])).toEqual([
      expect.stringContaining("OPS_ALERT_WEBHOOK is not set"),
      expect.stringContaining("OPS_ALERT_WEBHOOK is not set"),
    ]);

    vi.stubEnv("OPS_ALERT_WEBHOOK", URL);
    await check(LOW_BALANCE);
    expect(webhook).toHaveBeenCalledTimes(1);
  });

  it("keeps the address of the webhook out of the answer and the log", async () => {
    webhook.mockRejectedValue(new TypeError(`Failed to parse URL from ${URL}`));
    vi.mocked(measureOpsHealth).mockResolvedValue({ metrics: { ...HEALTHY, ...LOW_BALANCE }, unmeasured: [] });
    const body = await (await GET()).text();
    const logged = JSON.stringify([...log.mock.calls, ...warnings.mock.calls]);
    expect(logged).toContain("Failed to parse URL from OPS_ALERT_WEBHOOK");
    expect(logged + body).not.toContain("secret-part");
  });
});
