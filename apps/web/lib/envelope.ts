/**
 * Checking a verifier's verdict envelope (Witness `verdict-v1`) without trusting the verifier or Studio.
 *
 * This file runs in two places on purpose: on the server, to say what the checks found when the page is
 * built, and in the visitor's browser, where the same code re-checks the same bytes so the answer does not
 * rest on Studio's word. It therefore uses only what both have: Web Crypto and `TextEncoder`. No Node
 * `crypto`, no `Buffer`, no dependency.
 *
 * The formats are Witness's, as vendored in Pactwright-Kit (`vendor/witness-core/src/envelope.ts`,
 * `canonical.ts`): RFC 8785 canonical JSON, SHA-256, and an ed25519 signature over
 * `"conditional-release-verdict-v1:" + sha256(canonical(envelope without its signature))`.
 * `test/unit/envelope.test.ts` runs them against an envelope the hosted testnet verifier signed.
 */

export interface Criterion {
  id: string;
  verifier: string;
  result: "PASS" | "FAIL" | "UNKNOWN";
  code: string;
  reason: string;
  mandatory: boolean;
}

export interface EvidenceItem {
  type: string;
  uri: string;
  sha256: string;
  mimeType: string;
  uploader: string;
  createdAt: string;
}

export interface Envelope {
  agreementId: string;
  milestoneId: string;
  verifier: string;
  verifierType: string;
  criteria: Criterion[];
  evidence: EvidenceItem[];
  proofHash: string;
  signature: string;
  verdict: { decision: "ALLOW" | "DENY"; reasons: string[]; policyVersion: string };
  timestamp: string;
  conditionHash: string;
}

export const SIGNING_DOMAIN = "conditional-release-verdict-v1:";

const HEX64 = /^[0-9a-f]{64}$/;
const isString = (v: unknown): v is string => typeof v === "string" && v.length > 0;
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The envelope if `value` has its shape, or the first thing wrong with it. */
export function parseEnvelope(value: unknown): { ok: true; envelope: Envelope } | { ok: false; reason: string } {
  if (!isRecord(value)) return { ok: false, reason: "it is not a JSON object" };
  for (const key of ["agreementId", "milestoneId", "verifier", "verifierType", "signature", "timestamp"]) {
    if (!isString(value[key])) return { ok: false, reason: `"${key}" is missing` };
  }
  for (const key of ["proofHash", "conditionHash"]) {
    if (typeof value[key] !== "string" || !HEX64.test(value[key] as string)) return { ok: false, reason: `"${key}" is not a sha256 hex digest` };
  }
  const verdict = value.verdict;
  if (!isRecord(verdict) || (verdict.decision !== "ALLOW" && verdict.decision !== "DENY")) return { ok: false, reason: `"verdict.decision" is not ALLOW or DENY` };
  if (!Array.isArray(verdict.reasons) || !verdict.reasons.every((r) => typeof r === "string")) return { ok: false, reason: `"verdict.reasons" is not a list of codes` };
  if (!isString(verdict.policyVersion)) return { ok: false, reason: `"verdict.policyVersion" is missing` };
  if (!Array.isArray(value.criteria)) return { ok: false, reason: `"criteria" is not a list` };
  for (const c of value.criteria) {
    if (!isRecord(c) || !isString(c.id) || !isString(c.verifier) || !isString(c.code) || typeof c.reason !== "string" || typeof c.mandatory !== "boolean") {
      return { ok: false, reason: "a criterion is malformed" };
    }
    if (c.result !== "PASS" && c.result !== "FAIL" && c.result !== "UNKNOWN") return { ok: false, reason: "a criterion has no PASS, FAIL or UNKNOWN result" };
  }
  if (!Array.isArray(value.evidence)) return { ok: false, reason: `"evidence" is not a list` };
  for (const e of value.evidence) {
    if (!isRecord(e) || typeof e.sha256 !== "string" || !HEX64.test(e.sha256) || !isString(e.uri) || !isString(e.type) || !isString(e.mimeType)) {
      return { ok: false, reason: "an evidence item is malformed" };
    }
  }
  return { ok: true, envelope: value as unknown as Envelope };
}

/** RFC 8785 canonical JSON, as Witness's `canonicalize`: sorted keys, `undefined` dropped. */
export function canonicalize(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new TypeError("cannot canonicalize a non-finite number");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return "[" + value.map((v) => canonicalize(v === undefined ? null : v)).join(",") + "]";
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort();
    return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalize(record[k])).join(",") + "}";
  }
  throw new TypeError(`cannot canonicalize a value of type ${typeof value}`);
}

const encoder = new TextEncoder();

export async function sha256Hex(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** What was judged: the condition and the evidence hashes, and nothing else. */
export async function computeProofHash(envelope: Pick<Envelope, "conditionHash" | "evidence">): Promise<string> {
  return sha256Hex(canonicalize({ conditionHash: envelope.conditionHash, evidence: envelope.evidence.map((e) => e.sha256).sort() }));
}

const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** The 32-byte ed25519 key inside a Stellar `G…` address, or null if the address or its checksum is wrong. */
export function publicKeyBytes(address: string): Uint8Array | null {
  if (!/^G[A-Z2-7]{55}$/.test(address)) return null;
  const out = new Uint8Array(35);
  let bits = 0;
  let acc = 0;
  let at = 0;
  for (const ch of address) {
    acc = (acc << 5) | BASE32.indexOf(ch);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (acc >> bits) & 0xff;
    }
  }
  // 1 version byte (6 << 3 = account), 32 key bytes, CRC16-XMODEM little-endian.
  if (out[0] !== 6 << 3) return null;
  let crc = 0;
  for (const byte of out.subarray(0, 33)) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  if (out[33] !== (crc & 0xff) || out[34] !== crc >> 8) return null;
  return out.slice(1, 33);
}

function base64Bytes(text: string): Uint8Array | null {
  try {
    return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export type SignatureCheck = "valid" | "invalid" | "unsupported";

/**
 * Whether the envelope's signature is the named verifier's over these exact contents. "unsupported" means
 * this runtime's Web Crypto has no Ed25519 (older browsers): nothing was checked, which is not a failure of
 * the envelope.
 */
export async function checkSignature(envelope: Envelope): Promise<SignatureCheck> {
  const key = publicKeyBytes(envelope.verifier);
  const signature = base64Bytes(envelope.signature);
  if (!key || !signature || signature.length !== 64) return "invalid";
  const { signature: _omitted, ...body } = envelope;
  const payload = encoder.encode(SIGNING_DOMAIN + (await sha256Hex(canonicalize(body))));
  let imported: CryptoKey;
  try {
    imported = await globalThis.crypto.subtle.importKey("raw", key as BufferSource, { name: "Ed25519" }, false, ["verify"]);
  } catch {
    return "unsupported";
  }
  try {
    return (await globalThis.crypto.subtle.verify({ name: "Ed25519" }, imported, signature as BufferSource, payload)) ? "valid" : "invalid";
  } catch {
    return "invalid";
  }
}

export interface EnvelopeChecks {
  proofHash: boolean;
  signature: SignatureCheck;
}

export async function checkEnvelope(envelope: Envelope): Promise<EnvelopeChecks> {
  const [proof, signature] = await Promise.all([computeProofHash(envelope), checkSignature(envelope)]);
  return { proofHash: proof === envelope.proofHash, signature };
}
