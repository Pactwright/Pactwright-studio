/** `GET` / `DELETE /api/webhooks/{id}` — read a subscription and its delivery log, or delete it. Needs the manage token. */
import { deleteWebhook, readWebhook } from "@/lib/webhooks";

function token(request: Request): string | null {
  const auth = request.headers.get("authorization");
  return auth?.startsWith("Bearer ") ? auth.slice(7) : null;
}

const NOT_FOUND = { error: "No webhook with this id and token." };

export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const t = token(request);
  if (!t) return Response.json({ error: "Send the manage token as a Bearer token." }, { status: 401 });
  try {
    const view = await readWebhook(id, t);
    return view ? Response.json(view) : Response.json(NOT_FOUND, { status: 404 });
  } catch (err) {
    console.error("webhook read failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The webhook could not be read: the database did not answer." }, { status: 503 });
  }
}

export async function DELETE(request: Request, ctx: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await ctx.params;
  const t = token(request);
  if (!t) return Response.json({ error: "Send the manage token as a Bearer token." }, { status: 401 });
  try {
    return (await deleteWebhook(id, t)) ? Response.json({ deleted: true }) : Response.json(NOT_FOUND, { status: 404 });
  } catch (err) {
    console.error("webhook delete failed:", err instanceof Error ? err.message : err);
    return Response.json({ error: "The webhook could not be deleted: the database did not answer." }, { status: 503 });
  }
}
