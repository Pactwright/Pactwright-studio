/**
 * Pact id and condition hash, as the contract computes them (ADR-026). Server-side only: kept out of
 * `lib/verify.ts`, which the browser loads, so the Stellar SDK does not join the /verify bundle.
 */
import { createHash } from "node:crypto";
import { Address } from "@stellar/stellar-sdk";
import { canonicalize } from "@/lib/envelope";

/**
 * Witness `conditionHash()`: sha256 of the condition's RFC 8785 canonical JSON, hex. ADR-026.
 * Pinned to the contracts' `condition_hash.json` vectors (test/unit/pact-id-vectors.test.ts).
 */
export function conditionHashOf(condition: unknown): string {
  return createHash("sha256").update(Buffer.from(canonicalize(condition), "utf8")).digest("hex");
}

/**
 * The pact id: sha256(xdr(contract) ‖ xdr(buyer) ‖ xdr(seller) ‖ nonce_u64_be ‖ condition_hash), hex.
 * `contract` is the `pact` contract for escrow and the USDC SAC for exact-refund, so an id is valid on
 * one deployment of one network only (ADR-027, audit finding H-02). Pinned to the contracts'
 * `pact_id.json` vectors.
 */
export function pactIdOf(contract: string, buyer: string, seller: string, nonce: bigint, conditionHash: string): string {
  if (nonce < 0n || nonce > 0xffff_ffff_ffff_ffffn) throw new Error("nonce is not a u64");
  const n = Buffer.alloc(8);
  n.writeBigUInt64BE(nonce, 0);
  return createHash("sha256")
    .update(
      Buffer.concat([
        new Address(contract).toScVal().toXDR(),
        new Address(buyer).toScVal().toXDR(),
        new Address(seller).toScVal().toXDR(),
        n,
        Buffer.from(conditionHash, "hex"),
      ]),
    )
    .digest("hex");
}
