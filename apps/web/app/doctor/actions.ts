"use server";

import { headers } from "next/headers";
import { diagnose, type Diagnosis, type DoctorExpectations } from "@/lib/doctor";
import { readContract } from "@/lib/chain";
import { tryChainConfig } from "@/lib/release-chain";
import { clientKey } from "@/lib/release-http";
import { safeGet } from "@/lib/safe-fetch";
import { sponsorAccount } from "@/lib/ops/measure";
import { Throttle } from "@/lib/throttle";
import type { DoctorState } from "./state";

const throttle = new Throttle();
/** Each check fetches someone else's server, so a visitor gets a handful a minute. */
const WINDOW = { limit: 6, ms: 60_000 };

export async function checkSeller(_prev: DoctorState, formData: FormData): Promise<DoctorState> {
  const url = String(formData.get("url") ?? "").trim();
  if (!url) return { url, result: null, error: "Give the address of the seller's paid route." };
  if (url.length > 2048) return { url: url.slice(0, 200), result: null, error: "That address is too long to be a seller's route." };

  const h = await headers();
  const admitted = throttle.admit(`doctor:${clientKey(new Request("http://studio.local", { headers: h }))}`, WINDOW);
  if (!admitted.ok) return { url, result: null, error: `Too many checks from here. Try again in about ${admitted.retryAfterSeconds} s.` };

  let result: Diagnosis;
  try {
    result = await diagnose(url, (u) => safeGet(u), await expectations());
  } catch (err) {
    console.error("doctor: check failed:", err instanceof Error ? err.message : err);
    return { url, result: null, error: "The check failed inside Studio. Try again; if it keeps failing, it is Studio's fault, not the seller's." };
  }
  return { url, result, error: null };
}

/** What this Studio knows to compare against. Each piece is optional: a missing one becomes a skipped check. */
async function expectations(): Promise<DoctorExpectations> {
  const chain = tryChainConfig();
  if (!chain.ok) return {};
  const network = process.env.STELLAR_NETWORK?.trim();
  const out: DoctorExpectations = {
    network: network === "pubnet" ? "stellar:pubnet" : network === "testnet" ? "stellar:testnet" : undefined,
    pactContractId: chain.config.pactContractId,
  };
  try {
    const config = (await readContract(chain.config, sponsorAccount(), chain.config.pactContractId, "get_config", [])) as { token?: unknown };
    if (typeof config.token === "string") out.tokenId = config.token;
  } catch {
    // Without the token, the token check is skipped and says so.
  }
  return out;
}
