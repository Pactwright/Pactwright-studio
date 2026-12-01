/**
 * `GET /statement/<address>` — a buyer's or principal's pacts as CSV (the default) or `?format=json`.
 *
 * An account with no pacts gets a valid, empty statement: a header row, or an empty list. That is the true
 * answer, and a bookkeeping script should not have to treat "nothing bought" as an error.
 */
import { siteOrigin } from "@/lib/sellers";
import { ADDRESS, readStatement, STATEMENT_LIMIT, toCsv, toJson, type Statement } from "@/lib/statement";

export const dynamic = "force-dynamic";

const text = (body: string, status: number) =>
  new Response(`${body}\n`, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

export async function GET(request: Request, { params }: { params: Promise<{ address: string }> }): Promise<Response> {
  const { address } = await params;
  if (!ADDRESS.test(address ?? "")) return text("That is not a Stellar account address (G…, 56 characters).", 400);

  const format = new URL(request.url).searchParams.get("format") ?? "csv";
  if (format !== "csv" && format !== "json") return text(`format must be csv or json, not "${format.slice(0, 20)}".`, 400);

  let statement: Statement;
  try {
    statement = await readStatement(address);
  } catch (err) {
    console.error("statement: index unreadable:", err instanceof Error ? err.message : err);
    return new Response("The pact index can't be read right now. Try again in a minute.\n", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Retry-After": "60" },
    });
  }

  const origin = siteOrigin(request);
  const headers = new Headers({ "Cache-Control": "no-store", "X-Statement-Rows": String(statement.rows.length) });
  // Said in a header as well as in the JSON body, because a CSV has nowhere else to say it.
  if (statement.truncated) headers.set("X-Statement-Truncated", `first ${STATEMENT_LIMIT} pacts only`);

  if (format === "json") {
    headers.set("Content-Type", "application/json; charset=utf-8");
    return new Response(JSON.stringify(toJson(statement, origin), null, 2) + "\n", { headers });
  }
  headers.set("Content-Type", "text/csv; charset=utf-8");
  headers.set("Content-Disposition", `attachment; filename="pactwright-statement-${address.slice(0, 8)}.csv"`);
  return new Response(toCsv(statement, origin), { headers });
}
