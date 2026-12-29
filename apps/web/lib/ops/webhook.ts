/**
 * External webhook delivery for ops alerts.
 * ROADMAP XC-03, S-43, #45.
 */
import type { ProbeResult } from "./monitoring";

export interface AlertWebhookPayload {
  service: string;
  healthy: boolean;
  alerts: string[];
  probes: ProbeResult[];
  timestamp: string;
}

export interface WebhookOptions {
  url?: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
}

export interface WebhookDeliveryResult {
  delivered: boolean;
  attempts: number;
  error?: string;
}

/** Discord refuses a longer message. */
const MAX_MESSAGE_LENGTH = 2000;

/** The alert as a message for people. */
function messageOf(payload: AlertWebhookPayload): string {
  const message = [`${payload.service} is unhealthy`, ...payload.alerts.map((alert) => `- ${alert}`)].join("\n");
  return message.length > MAX_MESSAGE_LENGTH ? `${message.slice(0, MAX_MESSAGE_LENGTH - 1)}…` : message;
}

/**
 * Delivers alerts to OPS_ALERT_WEBHOOK with bounded timeout and retries.
 *
 * The body holds the message twice, because Slack only takes it as `text` and Discord only as `content`, and
 * each refuses a body without its own field.
 */
export async function deliverAlertWebhook(
  payload: AlertWebhookPayload,
  options: WebhookOptions = {}
): Promise<WebhookDeliveryResult> {
  const url = (options.url ?? process.env.OPS_ALERT_WEBHOOK)?.trim();
  if (!url) {
    return { delivered: false, attempts: 0 };
  }

  const message = messageOf(payload);
  const body = JSON.stringify({ ...payload, text: message, content: message });
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  const maxRetries = options.maxRetries ?? 2;

  let attempts = 0;
  let lastError: Error | undefined;

  for (let attempt = 1; attempt <= maxRetries + 1; attempt++) {
    attempts++;
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!res.ok) {
        throw new Error(`Webhook endpoint returned HTTP ${res.status}`);
      }

      return { delivered: true, attempts };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error(String(err));
      if (attempt <= maxRetries) {
        await new Promise((r) => setTimeout(r, attempt * 50));
      }
    }
  }

  // The address of a chat webhook is a secret, and fetch repeats one it can't parse in its error.
  return { delivered: false, attempts, error: lastError?.message.replaceAll(url, "OPS_ALERT_WEBHOOK") };
}
