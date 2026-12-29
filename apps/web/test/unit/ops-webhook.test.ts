import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { deliverAlertWebhook, AlertWebhookPayload } from "../../lib/ops/webhook";

describe("deliverAlertWebhook", () => {
  const samplePayload: AlertWebhookPayload = {
    service: "studio",
    healthy: false,
    alerts: ["Postgres error"],
    probes: [
      {
        name: "postgres",
        ok: false,
        alert: "Connection failed",
      },
    ],
    timestamp: "2026-11-01T14:00:00.000Z",
  };

  const originalEnv = process.env.OPS_ALERT_WEBHOOK;

  beforeEach(() => {
    delete process.env.OPS_ALERT_WEBHOOK;
  });

  afterEach(() => {
    if (originalEnv) {
      process.env.OPS_ALERT_WEBHOOK = originalEnv;
    } else {
      delete process.env.OPS_ALERT_WEBHOOK;
    }
  });

  it("returns delivered: false immediately if no webhook URL is configured", async () => {
    const result = await deliverAlertWebhook(samplePayload);
    expect(result).toEqual({ delivered: false, attempts: 0 });
  });

  it("successfully posts payload when fetch returns 200 OK", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
    });

    const result = await deliverAlertWebhook(samplePayload, {
      url: "https://ops.example.com/webhook",
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    expect(result).toEqual({ delivered: true, attempts: 1 });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [callUrl, options] = mockFetch.mock.calls[0];
    expect(callUrl).toBe("https://ops.example.com/webhook");
    expect(options.method).toBe("POST");
    expect(JSON.parse(options.body)).toMatchObject(samplePayload);
  });

  it("carries the message in the field each chat service insists on, short enough for both", async () => {
    const mockFetch = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    const send = (alerts: string[]) =>
      deliverAlertWebhook(
        { ...samplePayload, alerts },
        { url: "https://ops.example.com/webhook", fetchImpl: mockFetch as unknown as typeof fetch }
      );
    await send(["Postgres error", "Balance is low"]);
    await send(["x".repeat(5000)]);

    const [short, long] = mockFetch.mock.calls.map(([, options]) => JSON.parse(options.body));
    // Slack answers 400 `no_text` without `text`; Discord refuses a body without `content`.
    expect(short.text).toBe("studio is unhealthy\n- Postgres error\n- Balance is low");
    expect(short.content).toBe(short.text);
    expect(long.content).toHaveLength(2000);
    expect(long.alerts[0]).toHaveLength(5000);
  });

  it("never repeats the address of the webhook in its error", async () => {
    // No scheme, so the real fetch refuses it and quotes it in the message.
    const url = "hooks.example.com/services/T000/B000/secret-part";
    const result = await deliverAlertWebhook(samplePayload, { url, maxRetries: 0 });

    expect(result.delivered).toBe(false);
    expect(result.error).toContain("OPS_ALERT_WEBHOOK");
    expect(result.error).not.toContain("secret-part");
  });

  it("retries on HTTP 500 and fails when retries exhausted", async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
    });

    const result = await deliverAlertWebhook(samplePayload, {
      url: "https://ops.example.com/webhook",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxRetries: 2,
    });

    expect(result.delivered).toBe(false);
    expect(result.attempts).toBe(3); // 1 initial + 2 retries
    expect(result.error).toContain("HTTP 500");
    expect(mockFetch).toHaveBeenCalledTimes(3);
  });

  it("recovers on retry if an earlier attempt throws", async () => {
    let callCount = 0;
    const mockFetch = vi.fn().mockImplementation(async () => {
      callCount++;
      if (callCount === 1) {
        throw new Error("Network timeout");
      }
      return { ok: true, status: 204 };
    });

    const result = await deliverAlertWebhook(samplePayload, {
      url: "https://ops.example.com/webhook",
      fetchImpl: mockFetch as unknown as typeof fetch,
      maxRetries: 2,
    });

    expect(result.delivered).toBe(true);
    expect(result.attempts).toBe(2);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
