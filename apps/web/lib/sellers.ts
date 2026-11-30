/** A seller as the public pages know it: its address, and its registered name when it has one. */
import { db } from "@/lib/db";

export const SELLER_ADDRESS = /^G[A-Z2-7]{55}$/;

export async function sellerName(address: string): Promise<string | null> {
  const { rows } = await db().query<{ name: string }>("SELECT name FROM sellers WHERE address = $1", [address]);
  return rows[0]?.name ?? null;
}

/** Where Studio is served from, for absolute links in feeds and embed snippets. */
export function siteOrigin(request?: Request): string {
  const configured = process.env.STUDIO_PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (configured) return configured;
  if (request) return new URL(request.url).origin;
  return "https://pactwright-studio.vercel.app";
}
