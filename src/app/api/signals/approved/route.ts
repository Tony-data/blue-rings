/**
 * Each person's approve helper (Authorization: Bearer <helper key>) asks here for that person's approvals,
 * runs them on that person's own computer, then reports each one done. It only ever sees its own person's queue.
 */
import { keyOwner } from "@/lib/signals/keys";
import { markDone, pendingApprovals } from "@/lib/signals/pings";

export async function GET(request: Request) {
  const userId = await keyOwner(request, "helper");
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const items = await pendingApprovals(userId);
  return Response.json({
    approvals: items.map((p) => ({
      ping_id: p.id,
      kind: p.kind,
      headline: p.headline,
      title: p.title,
      outcome: p.outcome,
      side: p.side,
      price: p.price,
      token_id: p.tokenId,
      fill_ok: p.fillOk,
      fill_text: p.fillText,
      url: p.url,
      decided: p.decided,
    })),
  });
}

export async function POST(request: Request) {
  const userId = await keyOwner(request, "helper");
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const body = (await request.json().catch(() => ({}))) as { ping_id?: unknown };
  if (typeof body.ping_id !== "number") return Response.json({ error: "ping_id required" }, { status: 400 });
  return Response.json({ ok: await markDone(userId, body.ping_id) });
}
