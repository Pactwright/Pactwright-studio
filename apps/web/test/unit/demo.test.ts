/**
 * ADR-023: the playground is the only place Studio signs a pact call. What is pinned: it is off unless
 * fully configured, it never runs on mainnet, the request chooses nothing, a transfer that cannot succeed
 * is refused before anything is signed, and every limit is a sentence, not an error page.
 */
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Keypair, scValToNative } from "@stellar/stellar-sdk";

vi.mock("@/app/try/try-form", () => ({
  TryForm: ({ disabledReason }: { disabledReason: string | null }) => createElement("form", { "data-testid": "try-form", "data-disabled": disabledReason ? "yes" : "no" }, disabledReason ?? "button"),
}));
vi.mock("@/lib/chain", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/chain")>();
  return { ...actual, readContract: vi.fn() };
});

import TryPage from "@/app/try/page";
import { readContract } from "@/lib/chain";
import {
  DEMO_CAP_STROOPS,
  DEMO_CAP_USDC,
  DEMO_CLIENT_WINDOW,
  DEMO_SETTLE_LEDGERS,
  DEMO_VERDICT_LEDGERS,
  demoConditionHash,
  demoConfig,
  openDemoPact,
  openParams,
} from "@/lib/demo";
import { Throttle } from "@/lib/throttle";

const BUYER = Keypair.random();
const SELLER = Keypair.random().publicKey();
const CHAIN = { STELLAR_NETWORK: "testnet", STELLAR_RPC_URL: "https://rpc.example", PACT_CONTRACT_ID: "CDUXJJUNYFILEYHE3LITANJEKCDFERNAABOSG75OWATFVM776BCMFEV6", RECEIPT_ANCHOR_ID: "C2" };
const ENV = { ...CHAIN, DEMO_BUYER_SECRET: BUYER.secret(), DEMO_SELLER_ADDRESS: SELLER } as unknown as NodeJS.ProcessEnv;
const PACT_ID = Buffer.alloc(32, 7);

let clock = 0;
const deps = (over: Record<string, unknown> = {}) => ({
  env: ENV,
  throttle: new Throttle(() => clock),
  latestLedger: vi.fn(async () => 1_000),
  balance: vi.fn(async () => 5n * DEMO_CAP_STROOPS),
  verifier: vi.fn(async () => Buffer.alloc(32, 7)),
  submit: vi.fn(async () => ({ txHash: "ab".repeat(32), ledger: 1_002, returnValue: PACT_ID })),
  nonce: () => 42n,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  clock = 0;
  for (const key of ["DEMO_BUYER_SECRET", "DEMO_SELLER_ADDRESS", "STELLAR_NETWORK", "STELLAR_RPC_URL", "PACT_CONTRACT_ID", "RECEIPT_ANCHOR_ID"]) delete process.env[key];
});

describe("demoConfig", () => {
  it("is off when nothing is configured, which is the normal state", () => {
    expect(demoConfig(CHAIN as unknown as NodeJS.ProcessEnv)).toEqual({ kind: "off" });
  });

  it("never runs on mainnet, however it is configured", () => {
    expect(demoConfig({ ...ENV, STELLAR_NETWORK: "pubnet" } as NodeJS.ProcessEnv)).toMatchObject({ kind: "refused", reason: expect.stringContaining("never runs on mainnet") });
  });

  it("refuses half a configuration, a bad key, a bad seller, and buyer = seller", () => {
    expect(demoConfig({ ...CHAIN, DEMO_BUYER_SECRET: BUYER.secret() } as unknown as NodeJS.ProcessEnv)).toMatchObject({ kind: "refused", reason: expect.stringContaining("half configured") });
    expect(demoConfig({ ...ENV, DEMO_BUYER_SECRET: "nope" } as NodeJS.ProcessEnv)).toMatchObject({ kind: "refused", reason: expect.stringContaining("not a valid key") });
    expect(demoConfig({ ...ENV, DEMO_SELLER_ADDRESS: "nope" } as NodeJS.ProcessEnv)).toMatchObject({ kind: "refused" });
    expect(demoConfig({ ...ENV, DEMO_SELLER_ADDRESS: BUYER.publicKey() } as NodeJS.ProcessEnv)).toMatchObject({ kind: "refused", reason: expect.stringContaining("same account") });
  });

  it("refuses without a network, and never puts the secret in a reason", () => {
    const refused = demoConfig({ DEMO_BUYER_SECRET: BUYER.secret(), DEMO_SELLER_ADDRESS: SELLER } as unknown as NodeJS.ProcessEnv);
    expect(refused).toMatchObject({ kind: "refused" });
    expect(JSON.stringify(refused)).not.toContain(BUYER.secret());
    expect(JSON.stringify(refused)).not.toContain("STELLAR_RPC_URL");
  });

  it("is ready with a buyer, a seller and a chain", () => {
    expect(demoConfig(ENV)).toMatchObject({ kind: "ready", seller: SELLER });
  });
});

describe("openDemoPact", () => {
  it("opens a pact with fixed terms, signed by the demo buyer, on the configured contract", async () => {
    const d = deps();
    const outcome = await openDemoPact("visitor", d);
    expect(outcome).toEqual({ kind: "opened", pactId: "07".repeat(32), txHash: "ab".repeat(32), ledger: 1_002, verdictDeadline: 1_000 + DEMO_VERDICT_LEDGERS, settleDeadline: 1_000 + DEMO_SETTLE_LEDGERS });

    const [, signer, contractId, method, args] = d.submit.mock.calls[0] as unknown as [unknown, Keypair, string, string, unknown[]];
    expect(signer.publicKey()).toBe(BUYER.publicKey());
    expect(contractId).toBe(CHAIN.PACT_CONTRACT_ID);
    expect(method).toBe("open");
    expect(scValToNative(args[0] as never)).toMatchObject({
      buyer: BUYER.publicKey(),
      seller: SELLER,
      cap: DEMO_CAP_STROOPS,
      nonce: 42n,
      silence: 1,
      meter: ["None"],
      verdict_deadline: 1_120,
      settle_deadline: 1_240,
    });
  });

  it("refuses before signing when the demo account cannot cover the cap", async () => {
    const d = deps({ balance: vi.fn(async () => DEMO_CAP_STROOPS - 1n) });
    expect(await openDemoPact("visitor", d)).toEqual({ kind: "out-of-funds" });
    expect(d.submit).not.toHaveBeenCalled();
  });

  it("limits one visitor, then everyone, and signs nothing once limited", async () => {
    const d = deps();
    for (let i = 0; i < DEMO_CLIENT_WINDOW.limit; i++) expect((await openDemoPact("same", d)).kind).toBe("opened");
    expect(await openDemoPact("same", d)).toMatchObject({ kind: "throttled", scope: "client" });
    expect(d.submit).toHaveBeenCalledTimes(DEMO_CLIENT_WINDOW.limit);
    expect((await openDemoPact("someone-else", d)).kind).toBe("opened");
  });

  it("reports the chain unreachable, and a rejected transaction, without leaking why", async () => {
    expect(await openDemoPact("v", deps({ latestLedger: vi.fn(async () => Promise.reject(new Error("ECONNREFUSED 10.0.0.3"))) }))).toEqual({ kind: "chain-unreachable" });
    expect(await openDemoPact("v", deps({ submit: vi.fn(async () => Promise.reject(new Error("open rejected: AAAA")) ) }))).toEqual({ kind: "failed" });
    expect(await openDemoPact("v", deps({ submit: vi.fn(async () => ({ txHash: "t", ledger: 1, returnValue: undefined })) }))).toEqual({ kind: "failed" });
  });

  it("does nothing when off or refused", async () => {
    const d = deps({ env: CHAIN as unknown as NodeJS.ProcessEnv });
    expect(await openDemoPact("v", d)).toEqual({ kind: "off" });
    expect(d.submit).not.toHaveBeenCalled();
    expect(await openDemoPact("v", deps({ env: { ...ENV, STELLAR_NETWORK: "pubnet" } as NodeJS.ProcessEnv }))).toMatchObject({ kind: "refused" });
  });
});

describe("the pact it opens", () => {
  it("has a struct with sorted keys, which is what the contract decodes", () => {
    const map = openParams({ buyer: BUYER.publicKey(), seller: SELLER, nonce: 1n, conditionHash: demoConditionHash(1n), verdictDeadline: 10, settleDeadline: 20, verifier: Buffer.alloc(32, 7) }).map()!;
    const keys = map.map((e) => e.key().sym().toString());
    expect(keys).toEqual([...keys].sort());
    expect(keys).toEqual(["buyer", "cap", "condition_hash", "meter", "nonce", "seller", "settle_deadline", "silence", "verdict_deadline", "verifier"]);
  });

  it("gets its own condition hash per nonce, and costs ten cents", () => {
    expect(demoConditionHash(1n)).toHaveLength(32);
    expect(demoConditionHash(1n).equals(demoConditionHash(2n))).toBe(false);
    expect(DEMO_CAP_USDC).toBe("0.10");
  });
});

describe("/try", () => {
  const render = async () => renderToStaticMarkup(await TryPage());
  const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const configure = () => Object.assign(process.env, ENV);

  it("off: says it isn't set up and points at the simulator and the ledger, with no form", async () => {
    const html = await render();
    expect(html).toContain('data-testid="try-off"');
    expect(html).toContain('href="/#simulator"');
    expect(html).not.toContain("try-form");
  });

  it("refused: shows the reason and no form", async () => {
    Object.assign(process.env, ENV, { STELLAR_NETWORK: "pubnet" });
    const html = await render();
    expect(html).toContain('data-testid="try-refused"');
    expect(text(html)).toContain("never runs on mainnet");
    expect(html).not.toContain("try-form");
  });

  it("ready: shows the demo account, what it can afford, and the button", async () => {
    configure();
    vi.mocked(readContract).mockImplementation(async (_c, _s, _id, method) => (method === "get_config" ? { token: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" } : 5_000_000n));
    const html = await render();
    expect(text(html)).toContain("0.50 USDC");
    expect(text(html)).toContain("enough for 5 more demo pacts");
    expect(html).toContain('data-disabled="no"');
  });

  it("out of funds: no button, and says the money comes back when pacts are released", async () => {
    configure();
    vi.mocked(readContract).mockImplementation(async (_c, _s, _id, method) => (method === "get_config" ? { token: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" } : 0n));
    const html = await render();
    expect(html).toContain('data-disabled="yes"');
    expect(text(html)).toContain("locked in pacts other visitors opened");
  });

  it("balance unreadable: says unknown and still offers the button, since the open re-checks", async () => {
    configure();
    vi.mocked(readContract).mockRejectedValue(new Error("rpc down"));
    const html = await render();
    expect(text(html)).toContain("Unknown");
    expect(text(html)).toContain("couldn't be read just now");
    expect(html).toContain('data-disabled="no"');
  });
});
