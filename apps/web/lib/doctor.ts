/**
 * The seller doctor: fetch a seller's endpoint the way a buyer's agent would, and say what a buyer would
 * trip over.
 *
 * It only reads what the endpoint answers to an unpaid request. It pays nothing and proves nothing about
 * delivery: a seller that passes every check here can still fail to deliver. The report says that too.
 */
import type { Fetcher, FetchRefusal } from "@/lib/safe-fetch";

export type Level = "pass" | "fail" | "warn" | "skip";

export interface Finding {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** What to change, when there is something to change. */
  fix?: string;
}

export type Diagnosis =
  /** Nothing was fetched: the address itself is the problem. */
  | { kind: "refused"; reason: FetchRefusal; message: string }
  /** The endpoint answered; `findings` is what the answer shows. */
  | { kind: "report"; url: string; status: number; findings: Finding[]; counts: Record<Level, number> };

export interface DoctorExpectations {
  /** `stellar:testnet` or `stellar:pubnet`, when this Studio is on one of them. */
  network?: string;
  pactContractId?: string;
  /** The token the pact contract accepts, when it could be read. */
  tokenId?: string;
}

const HEX64 = /^[0-9a-f]{64}$/i;
const ACCOUNT = /^G[A-Z2-7]{55}$/;
const CONTRACT = /^C[A-Z2-7]{55}$/;

export const REFUSALS: Record<FetchRefusal, string> = {
  "not-a-url": "That is not a URL. Give the full address of the paid route, starting with https://.",
  "not-https": "Only https:// addresses are checked. A buyer's agent should not send payment details over plain http either.",
  port: "Only the standard https port is checked. Remove the port from the address.",
  credentials: "The address contains a username or password. Remove them; a seller endpoint should not need them.",
  "private-address": "That address points at a private or local network, which Studio will not fetch. Use the endpoint's public address.",
  unresolvable: "That host name does not resolve. Check the spelling, and that the domain's DNS is set up.",
  timeout: "The endpoint did not answer within 8 seconds. A buyer's agent would give up too.",
  unreachable: "Studio could not connect to that address. Check that the server is running and reachable from the internet.",
  tls: "The endpoint's TLS certificate was not accepted. Check that it is valid for this host name and not expired.",
};

export async function diagnose(input: string, fetcher: Fetcher, expect: DoctorExpectations = {}): Promise<Diagnosis> {
  const res = await fetcher(input);
  if (!res.ok) return { kind: "refused", reason: res.reason, message: REFUSALS[res.reason] };

  const findings: Finding[] = [];
  const add = (f: Finding) => findings.push(f);

  // 1. The status an unpaid request gets.
  if (res.status === 402) {
    add({ id: "status", level: "pass", title: "Asks for payment", detail: "An unpaid request gets 402 Payment Required." });
  } else if (res.status >= 200 && res.status < 300) {
    add({
      id: "status",
      level: "fail",
      title: "Serves without payment",
      detail: `An unpaid request got ${res.status} and a response body. Either this route is free, or the pact middleware is not in front of it.`,
      fix: "Put the pact() middleware before the route's handler, and give the doctor the paid route's address.",
    });
  } else if (res.status >= 300 && res.status < 400) {
    add({
      id: "status",
      level: "fail",
      title: "Redirects",
      detail: `The endpoint answered ${res.status}${res.headers.location ? ` to ${res.headers.location.slice(0, 200)}` : ""}. Studio does not follow redirects, and a buyer's agent may not either.`,
      fix: "Give the final address, or serve the 402 from this one.",
    });
  } else {
    add({
      id: "status",
      level: "fail",
      title: `Answers ${res.status}`,
      detail: res.status === 404 ? "There is no route at this address." : res.status >= 500 ? "The server failed while answering." : `An unpaid request should get 402, not ${res.status}.`,
      fix: res.status === 404 ? "Check the path, including any required query parameters." : "Check the server's own log for this request.",
    });
  }
  if (res.status !== 402) return finish(input, res.status, findings);

  // 2. The payment requirements: x402 v2 carries them in the body and in a header.
  const requirements = readRequirements(res.body, res.headers["payment-required"]);
  if (!requirements.ok) {
    add({ id: "requirements", level: "fail", title: "Payment terms unreadable", detail: requirements.reason, fix: "Use @pactwright-kit/seller's pact() middleware, which writes x402 v2 terms." });
    return finish(input, res.status, findings);
  }
  const terms = requirements.value;
  if (terms.x402Version !== 2) {
    add({ id: "version", level: "fail", title: "Not x402 v2", detail: `The terms say x402Version ${JSON.stringify(terms.x402Version)}. The Kit's agent reads version 2 only.` });
  }
  const accepts = Array.isArray(terms.accepts) ? (terms.accepts as unknown[]) : [];
  if (accepts.length === 0) {
    add({ id: "accepts", level: "fail", title: "No way to pay", detail: "The terms list no accepted payment (`accepts` is empty or missing)." });
    return finish(input, res.status, findings);
  }
  add({ id: "requirements", level: "pass", title: "Payment terms readable", detail: `x402 v2 terms with ${accepts.length} accepted payment${accepts.length === 1 ? "" : "s"}.` });

  const offer = accepts.find((a) => isRecord(a) && isRecord(a.extra) && isRecord(a.extra.pactwright));
  if (!isRecord(offer)) {
    add({
      id: "pact",
      level: "fail",
      title: "No pact terms",
      detail: "None of the accepted payments carries `extra.pactwright`. This is a plain x402 endpoint: a buyer can pay, with no condition, verdict or refund.",
      fix: "Wrap the route in pact() from @pactwright-kit/seller.",
    });
    return finish(input, res.status, findings);
  }
  const pact = (offer.extra as Record<string, unknown>).pactwright as Record<string, unknown>;

  // 3. Money: where it goes, how much, in what.
  const scheme = String(offer.scheme ?? "");
  const mode = String(pact.mode ?? "");
  const wanted = mode === "escrow" ? "pact" : mode === "exact-refund" ? "exact" : null;
  if (!wanted) add({ id: "mode", level: "fail", title: "Unknown mode", detail: `The terms say mode ${JSON.stringify(pact.mode)}. Pactwright has two: exact-refund and escrow.` });
  else if (scheme !== wanted) add({ id: "mode", level: "fail", title: "Mode and scheme disagree", detail: `Mode ${mode} is paid with scheme "${wanted}", but the terms say "${scheme}".` });
  else add({ id: "mode", level: "pass", title: `${mode === "escrow" ? "Escrow" : "Exact refund"} mode`, detail: mode === "escrow" ? "The pact contract holds the buyer's money until a verdict." : "The buyer pays you directly; a DENY is refunded from your RefundVault." });

  const payTo = String(offer.payTo ?? "");
  add(
    ACCOUNT.test(payTo)
      ? { id: "payto", level: "pass", title: "Seller account", detail: `Payments go to ${payTo.slice(0, 4)}…${payTo.slice(-4)}.` }
      : { id: "payto", level: "fail", title: "Seller account invalid", detail: `payTo is ${JSON.stringify(offer.payTo)}, not a Stellar account address.`, fix: "Set SELLER_ADDRESS to your G… account." },
  );

  const amount = String(offer.amount ?? "");
  add(
    /^[1-9]\d*$/.test(amount)
      ? { id: "amount", level: "pass", title: "Price", detail: `${stroopsToUsdc(amount)} USDC a call.` }
      : { id: "amount", level: "fail", title: "Price invalid", detail: `amount is ${JSON.stringify(offer.amount)}; it must be a positive whole number of stroops (1 USDC = 10,000,000).` },
  );

  const network = String(offer.network ?? "");
  if (!expect.network) add({ id: "network", level: "skip", title: "Network not compared", detail: `The terms name ${network || "no network"}. This Studio has no network to compare it with.` });
  else if (network === expect.network) add({ id: "network", level: "pass", title: "Network", detail: `${network}, the network this Studio follows.` });
  else add({ id: "network", level: "fail", title: "Different network", detail: `The terms name ${network || "no network"}; this Studio follows ${expect.network}. Pacts opened there will not appear here.` });

  const asset = String(offer.asset ?? "");
  if (!CONTRACT.test(asset)) add({ id: "asset", level: "fail", title: "Payment token invalid", detail: `asset is ${JSON.stringify(offer.asset)}, not a contract address.`, fix: "Set USDC_SAC_ID to the USDC contract for this network." });
  else if (!expect.tokenId) add({ id: "asset", level: "skip", title: "Payment token not compared", detail: "Studio could not read which token the pact contract accepts, so the token was not compared." });
  else if (asset === expect.tokenId) add({ id: "asset", level: "pass", title: "Payment token", detail: "The token is the one the pact contract accepts." });
  else add({ id: "asset", level: mode === "escrow" ? "fail" : "warn", title: "Different payment token", detail: `The terms ask for ${asset.slice(0, 4)}…${asset.slice(-4)}, which is not the token the pact contract accepts.${mode === "escrow" ? " The contract will refuse to open this pact." : ""}` });

  // 4. What the buyer is promised, and by whom it is judged.
  if (isRecord(pact.condition) && typeof pact.condition.kind === "string" && pact.condition.kind) {
    add({ id: "condition", level: "pass", title: "Condition", detail: `Delivery is judged as "${pact.condition.kind}". It is frozen before the buyer pays.` });
  } else {
    add({ id: "condition", level: "fail", title: "No condition", detail: "The terms carry no condition with a `kind`, so nothing says what a correct delivery is.", fix: "Return a condition object from the route's `condition` option." });
  }

  const deliveryKey = String(pact.deliveryKey ?? "");
  add(
    HEX64.test(deliveryKey)
      ? { id: "delivery-key", level: "pass", title: "Delivery key", detail: "The terms name the key your delivery receipts are signed with." }
      : { id: "delivery-key", level: "fail", title: "Delivery key missing", detail: "deliveryKey is not 64 hex characters, so a buyer cannot check your delivery receipt.", fix: "Set SELLER_DELIVERY_KEY to a 32-byte hex seed." },
  );

  const verifierKey = String(pact.verifier ?? "");
  if (!HEX64.test(verifierKey)) {
    add({ id: "verifier", level: "fail", title: "Verifier key missing", detail: "verifier is not 64 hex characters, so no verdict on this purchase can be checked.", fix: "Set VERIFIER_PUBLIC_KEY to your verifier's key." });
  } else {
    add(await checkVerifier(verifierKey, pact.verifierUrl, fetcher));
  }

  // 5. Mode-specific terms.
  if (mode === "escrow") {
    const contract = String(pact.pactContract ?? "");
    if (!CONTRACT.test(contract)) add({ id: "contract", level: "fail", title: "No pact contract", detail: "Escrow terms must name the pact contract.", fix: "Set PACT_CONTRACT_ID." });
    else if (!expect.pactContractId) add({ id: "contract", level: "skip", title: "Pact contract not compared", detail: "This Studio follows no pact contract to compare it with." });
    else if (contract === expect.pactContractId) add({ id: "contract", level: "pass", title: "Pact contract", detail: "The contract this Studio follows, so these pacts will appear here." });
    else add({ id: "contract", level: "warn", title: "Different pact contract", detail: `The terms name ${contract.slice(0, 4)}…${contract.slice(-4)}, not the contract this Studio follows. Its pacts will not appear here.` });

    if (pact.silence !== "refund" && pact.silence !== "pay") add({ id: "silence", level: "warn", title: "Silence policy not stated", detail: "The terms do not say what happens if no verdict arrives. A buyer cannot tell before paying." });
    else add({ id: "silence", level: "pass", title: "Silence policy", detail: pact.silence === "refund" ? "If no verdict arrives in time, the buyer is refunded." : "If no verdict arrives in time, you may settle the full amount. Buyers will weigh that." });
  } else if (mode === "exact-refund") {
    const vault = String(pact.refundVault ?? "");
    add(
      CONTRACT.test(vault)
        ? { id: "vault", level: "pass", title: "Refund vault", detail: "The terms name the vault a DENY is refunded from. Keep it funded: the doctor cannot see its balance." }
        : {
            id: "vault",
            level: "fail",
            title: "No refund vault",
            detail: "Exact-refund terms name no RefundVault. The buyer is paying you directly with nothing to claim a refund from.",
            fix: "Deploy a RefundVault and set SELLER_REFUND_VAULT_ID, or use escrow mode.",
          },
    );
    const window = Number(pact.refundWindowLedgers);
    if (!Number.isInteger(window) || window <= 0) add({ id: "window", level: "warn", title: "Refund window not stated", detail: "The terms do not say how long a buyer may claim a refund." });
  }

  add({
    id: "trustline",
    level: "skip",
    title: "USDC trustline not checked",
    detail: "The doctor cannot see whether the seller account can receive USDC. Without a trustline every payment to it fails.",
    fix: "The seller server's own startup check reports this; read its first log lines.",
  });

  return finish(input, res.status, findings);
}

async function checkVerifier(key: string, verifierUrl: unknown, fetcher: Fetcher): Promise<Finding> {
  if (typeof verifierUrl !== "string" || !verifierUrl) {
    return { id: "verifier", level: "warn", title: "Verifier has no address", detail: "The terms name a verifier key but no verifierUrl, so a buyer's agent cannot ask for a verdict." };
  }
  const health = await fetcher(`${verifierUrl.replace(/\/+$/, "")}/health`);
  if (!health.ok) {
    return { id: "verifier", level: "warn", title: "Verifier not reachable", detail: `The verifier at ${verifierUrl.slice(0, 120)} could not be checked (${health.reason}). A buyer could not get a verdict from it right now.` };
  }
  let body: unknown;
  try {
    body = JSON.parse(health.body);
  } catch {
    body = null;
  }
  const served = isRecord(body) && typeof body.verifierHex === "string" ? body.verifierHex.toLowerCase() : null;
  if (health.status !== 200 || !served) {
    return { id: "verifier", level: "warn", title: "Verifier did not identify itself", detail: `${verifierUrl.slice(0, 120)}/health answered ${health.status} without a verifier key, so the key in your terms could not be confirmed.` };
  }
  if (served !== key.toLowerCase()) {
    return {
      id: "verifier",
      level: "fail",
      title: "Verifier key does not match",
      detail: "The verifier at verifierUrl signs with a different key from the one in your terms. Its verdicts on your pacts would be rejected.",
      fix: "Copy verifierHex from the verifier's /health into VERIFIER_PUBLIC_KEY.",
    };
  }
  return { id: "verifier", level: "pass", title: "Verifier", detail: "The verifier is reachable and signs with the key named in the terms." };
}

function readRequirements(body: string, header: string | undefined): { ok: true; value: Record<string, unknown> } | { ok: false; reason: string } {
  for (const candidate of [body, header ? decodeBase64(header) : null]) {
    if (!candidate) continue;
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (isRecord(parsed) && ("accepts" in parsed || "x402Version" in parsed)) return { ok: true, value: parsed };
    } catch {
      // Try the next place the terms can be.
    }
  }
  return { ok: false, reason: "The 402 carries no x402 payment terms: neither the body nor the PAYMENT-REQUIRED header is JSON with an `accepts` list." };
}

function decodeBase64(value: string): string | null {
  try {
    return Buffer.from(value, "base64").toString("utf8");
  } catch {
    return null;
  }
}

function stroopsToUsdc(stroops: string): string {
  const v = BigInt(stroops);
  const frac = (v % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${v / 10_000_000n}.${frac}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function finish(url: string, status: number, findings: Finding[]): Diagnosis {
  const counts: Record<Level, number> = { pass: 0, fail: 0, warn: 0, skip: 0 };
  for (const f of findings) counts[f.level] += 1;
  return { kind: "report", url, status, findings, counts };
}
