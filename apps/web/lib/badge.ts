/**
 * The "Protected by Pactwright" badge: a small SVG a seller embeds, drawn from the same numbers as
 * `/seller/<address>`.
 *
 * It follows the seller page's rule: no percentage below MIN_SAMPLE closed pacts. A badge is read at a
 * glance, so it must never turn two purchases into a rate.
 */
import { reputationOf, type Stats } from "@/lib/stats";

export type BadgeState = "record" | "empty" | "invalid" | "unavailable";

export function badgeMessage(state: BadgeState, stats?: Stats): string {
  if (state === "invalid") return "not a seller address";
  if (state === "unavailable") return "record unavailable";
  if (state === "empty" || !stats || stats.totals.pacts === 0) return "no pacts indexed";
  const rep = reputationOf(stats);
  const pacts = `${stats.totals.pacts.toLocaleString("en-US")} ${stats.totals.pacts === 1 ? "pact" : "pacts"}`;
  return rep.fullRefundRate == null ? pacts : `${pacts} · ${rep.fullRefundRate}% fully refunded`;
}

// The page's own tokens (app/globals.css :root), written out because an embedded image has no stylesheet.
const INK = "#12100e";
const PAPER = "#d9cdbb";
const WAX = "#e0505f";
const SURFACE = "#1d1814";

const LABEL = "Pactwright";

export function renderBadge(message: string): string {
  // Verdana-ish 11px averages about 6.4px a character; a few pixels wide is better than clipped text.
  const width = (text: string) => Math.ceil(text.length * 6.4) + 16;
  const left = width(LABEL) + 14;
  const right = width(message);
  const total = left + right;
  const safe = escapeXml(message);
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${total}" height="28" viewBox="0 0 ${total} 28" role="img" aria-label="${LABEL}: ${safe}">` +
    `<title>${LABEL}: ${safe}</title>` +
    `<rect width="${total}" height="28" rx="5" fill="${INK}"/>` +
    `<rect x="${left}" width="${right}" height="28" rx="5" fill="${SURFACE}"/>` +
    `<rect x="${left}" width="6" height="28" fill="${SURFACE}"/>` +
    `<circle cx="14" cy="14" r="5" fill="${WAX}"/>` +
    `<g fill="${PAPER}" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">` +
    `<text x="26" y="18">${LABEL}</text>` +
    `<text x="${left + 8}" y="18">${safe}</text>` +
    `</g></svg>`
  );
}

export function escapeXml(text: string): string {
  return text.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c]!);
}
