/**
 * The playground's demo buyer: one key Studio holds so a visitor can open a real pact without a wallet.
 * ADR-023.
 *
 * This is the only place Studio signs a pact call, so everything about it is fixed in code and not taken
 * from the request: who pays (the demo buyer), who is named seller (one configured account), how much
 * (ten cents), and the deadlines. A visitor chooses nothing but to press the button.
 *
 * The money is not spent. Nobody delivers or judges a demo pact, so once its verdict deadline passes the
 * contract lets anyone release it, and the whole amount returns to the demo buyer.
 */
import { Address, Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { createHash, randomBytes } from "node:crypto";
import { chainConfig, invoke, readContract, type ChainConfig } from "@/lib/chain";
import { Throttle } from "@/lib/throttle";

/** Ten cents of test USDC per demo pact, in stroops. */
export const DEMO_CAP_STROOPS = 1_000_000n;
/** About ten minutes at 5 s a ledger: long enough to look at the page, short enough to see it open. */
export const DEMO_VERDICT_LEDGERS = 120;
export const DEMO_SETTLE_LEDGERS = 240;

/** Per visitor, and across all visitors of one server instance. The balance is the hard limit. */
export const DEMO_CLIENT_WINDOW = { limit: 3, ms: 60 * 60_000 };
export const DEMO_GLOBAL_WINDOW = { limit: 60, ms: 24 * 60 * 60_000 };

export type DemoConfig =
  | { kind: "ready"; buyer: Keypair; seller: string; chain: ChainConfig }
  /** Not set up on this deployment: the normal state, not a fault. */
  | { kind: "off" }
  /** Set up wrongly, or on a network where it must never run. `reason` is safe to show. */
  | { kind: "refused"; reason: string };

export function demoConfig(env: NodeJS.ProcessEnv = process.env): DemoConfig {
  const secret = env.DEMO_BUYER_SECRET?.trim();
  const seller = env.DEMO_SELLER_ADDRESS?.trim();
  if (!secret && !seller) return { kind: "off" };
  if (env.STELLAR_NETWORK?.trim() === "pubnet") return { kind: "refused", reason: "The playground never runs on mainnet: it holds a key on the server." };
  if (!secret || !seller) return { kind: "refused", reason: "The playground is half configured: it needs both a demo buyer and a demo seller." };

  let buyer: Keypair;
  try {
    buyer = Keypair.fromSecret(secret);
  } catch {
    return { kind: "refused", reason: "The playground's demo buyer key is not a valid key." };
  }
  if (!StrKey.isValidEd25519PublicKey(seller)) return { kind: "refused", reason: "The playground's demo seller is not a valid account address." };
  if (seller === buyer.publicKey()) return { kind: "refused", reason: "The playground's buyer and seller are the same account, which the contract refuses." };

  let chain: ChainConfig;
  try {
    chain = chainConfig(env);
  } catch {
    return { kind: "refused", reason: "This Studio isn't connected to a Stellar network, so the playground can't open a pact." };
  }
  return { kind: "ready", buyer, seller, chain };
}

export interface DemoStatus {
  buyer: string;
  seller: string;
  /** Test USDC the demo buyer holds, in stroops; null when it could not be read. */
  balanceStroops: bigint | null;
  /** How many more demo pacts that balance covers. */
  affordable: number | null;
}

/** The demo buyer's balance, read from the token the pact contract itself names. Never throws. */
export async function demoStatus(config: Extract<DemoConfig, { kind: "ready" }>): Promise<DemoStatus> {
  const buyer = config.buyer.publicKey();
  let balance: bigint | null = null;
  try {
    balance = await readBalance(config);
  } catch (err) {
    console.warn("playground: balance unreadable:", err instanceof Error ? err.message : err);
  }
  return { buyer, seller: config.seller, balanceStroops: balance, affordable: balance == null ? null : Number(balance / DEMO_CAP_STROOPS) };
}

/**
 * The pact contract's configured verifier. The demo buyer is Studio itself on testnet, so the
 * contract is the source; a rotation that lands first only makes this one `open` fail.
 */
async function readVerifier(config: Extract<DemoConfig, { kind: "ready" }>): Promise<Buffer> {
  const pactConfig = (await readContract(config.chain, config.buyer.publicKey(), config.chain.pactContractId, "get_config", [])) as { verifier?: unknown };
  const key = pactConfig.verifier;
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new Error("the pact contract named no verifier key");
  return Buffer.from(key);
}

async function readBalance(config: Extract<DemoConfig, { kind: "ready" }>): Promise<bigint> {
  const buyer = config.buyer.publicKey();
  const pactConfig = (await readContract(config.chain, buyer, config.chain.pactContractId, "get_config", [])) as { token?: unknown };
  const token = String(pactConfig.token ?? "");
  if (!StrKey.isValidContract(token)) throw new Error("the pact contract named no token");
  const raw = await readContract(config.chain, buyer, token, "balance", [new Address(buyer).toScVal()]);
  return BigInt(raw as bigint | string | number);
}

export type DemoOutcome =
  | { kind: "opened"; pactId: string; txHash: string; ledger: number; verdictDeadline: number; settleDeadline: number }
  | { kind: "off" }
  | { kind: "refused"; reason: string }
  | { kind: "throttled"; retryAfterSeconds: number; scope: "client" | "everyone" }
  | { kind: "out-of-funds" }
  | { kind: "chain-unreachable" }
  /** The contract or the network rejected the transaction. `detail` is logged, not shown. */
  | { kind: "failed" };

const shared = new Throttle();

export interface DemoDeps {
  env?: NodeJS.ProcessEnv;
  throttle?: Throttle;
  /** Stand-ins for the three chain calls, for tests. */
  latestLedger?: (chain: ChainConfig) => Promise<number>;
  balance?: (config: Extract<DemoConfig, { kind: "ready" }>) => Promise<bigint>;
  /** The verifier key the pact contract is configured with, which `open` must name (ADR-029). */
  verifier?: (config: Extract<DemoConfig, { kind: "ready" }>) => Promise<Buffer>;
  submit?: typeof invoke;
  nonce?: () => bigint;
}

export async function openDemoPact(client: string, deps: DemoDeps = {}): Promise<DemoOutcome> {
  const config = demoConfig(deps.env);
  if (config.kind !== "ready") return config;

  const throttle = deps.throttle ?? shared;
  const mine = throttle.admit(`demo:client:${client}`, DEMO_CLIENT_WINDOW);
  if (!mine.ok) return { kind: "throttled", retryAfterSeconds: mine.retryAfterSeconds, scope: "client" };
  const all = throttle.admit("demo:everyone", DEMO_GLOBAL_WINDOW);
  if (!all.ok) return { kind: "throttled", retryAfterSeconds: all.retryAfterSeconds, scope: "everyone" };

  let now: number;
  let balance: bigint;
  let verifier: Buffer;
  try {
    [now, balance, verifier] = await Promise.all([
      (deps.latestLedger ?? latestLedger)(config.chain),
      (deps.balance ?? readBalance)(config),
      (deps.verifier ?? readVerifier)(config),
    ]);
  } catch (err) {
    console.warn("playground: chain unreachable:", err instanceof Error ? err.message : err);
    return { kind: "chain-unreachable" };
  }
  // Checked before signing: a transfer that cannot succeed should not cost the demo account a fee.
  if (balance < DEMO_CAP_STROOPS) return { kind: "out-of-funds" };

  const verdictDeadline = now + DEMO_VERDICT_LEDGERS;
  const settleDeadline = now + DEMO_SETTLE_LEDGERS;
  const nonce = (deps.nonce ?? randomNonce)();
  const params = openParams({
    buyer: config.buyer.publicKey(),
    seller: config.seller,
    nonce,
    conditionHash: demoConditionHash(nonce),
    verdictDeadline,
    settleDeadline,
    verifier,
  });

  try {
    const sent = await (deps.submit ?? invoke)(config.chain, config.buyer, config.chain.pactContractId, "open", [params]);
    const pactId = pactIdOf(sent.returnValue);
    if (!pactId) {
      console.error("playground: open succeeded but returned no pact id; tx", sent.txHash);
      return { kind: "failed" };
    }
    return { kind: "opened", pactId, txHash: sent.txHash, ledger: sent.ledger, verdictDeadline, settleDeadline };
  } catch (err) {
    console.error("playground: open failed:", err instanceof Error ? err.message : err);
    return { kind: "failed" };
  }
}

async function latestLedger(chain: ChainConfig): Promise<number> {
  const { server } = await import("@/lib/chain");
  return (await server(chain).getLatestLedger()).sequence;
}

function randomNonce(): bigint {
  return randomBytes(8).readBigUInt64BE();
}

/** What a demo pact "buys": nothing. The condition says so, and the nonce keeps each pact's hash its own. */
export function demoConditionHash(nonce: bigint): Buffer {
  return createHash("sha256").update(JSON.stringify({ kind: "studio.playground", note: "No delivery; released after the verdict deadline.", nonce: nonce.toString() })).digest();
}

/**
 * The contract's `OpenParams` as an ScVal. A Soroban struct is a map with symbol keys in sorted order; the
 * unit enum variant `Metering::None` is a one-element vector holding its name, and `Silence::Refund` is 1.
 */
export function openParams(p: { buyer: string; seller: string; nonce: bigint; conditionHash: Buffer; verdictDeadline: number; settleDeadline: number; verifier: Buffer }): xdr.ScVal {
  const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return xdr.ScVal.scvMap([
    entry("buyer", new Address(p.buyer).toScVal()),
    entry("cap", nativeToScVal(DEMO_CAP_STROOPS, { type: "i128" })),
    entry("condition_hash", xdr.ScVal.scvBytes(p.conditionHash)),
    entry("meter", xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("None")])),
    entry("nonce", nativeToScVal(p.nonce, { type: "u64" })),
    entry("seller", new Address(p.seller).toScVal()),
    entry("settle_deadline", xdr.ScVal.scvU32(p.settleDeadline)),
    entry("silence", xdr.ScVal.scvU32(1)),
    entry("verdict_deadline", xdr.ScVal.scvU32(p.verdictDeadline)),
    entry("verifier", xdr.ScVal.scvBytes(p.verifier)),
  ]);
}

function pactIdOf(value: unknown): string | null {
  if (value instanceof Uint8Array && value.length === 32) return Buffer.from(value).toString("hex");
  return null;
}

/** Ten cents as the page prints it, from the same constant the transaction uses. */
export const DEMO_CAP_USDC = (() => {
  const whole = DEMO_CAP_STROOPS / 10_000_000n;
  const frac = (DEMO_CAP_STROOPS % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "").padEnd(2, "0");
  return `${whole}.${frac}`;
})();

