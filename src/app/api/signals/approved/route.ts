/**
 * Each person's approve helper (Authorization: Bearer <helper key>) asks here for that person's approvals,
 * runs them on that person's own computer, then reports each one done. It only ever sees its own person's queue.
 */
import { keyOwner } from "@/lib/signals/keys";
import { markDone, pendingApprovals } from "@/lib/signals/pings";

// A helper from before the bell (lib/signals/bell.ts) asks every 10 s, and one of those kept the database awake all day.
// So "nothing for you" is remembered per key until the bell rings or the half hour comes.
const nothing = new Map<string, { rang: number; until: number }>();

export async function GET(request: Request) {
  const key = request.headers.get("authorization") ?? "", known = nothing.get(key);
  const bell = (await fetch(new URL("/api/signals/bell", request.url), { cache: "no-store" }).then((r) => r.json()).catch(() => null)) as { rang: number } | null;
  if (bell && known?.rang === bell.rang && Date.now() < known.until) return Response.json({ approvals: [] });
  const userId = await keyOwner(request, "helper");
  if (!userId) return Response.json({ error: "unauthorized" }, { status: 401 });
  const items = await pendingApprovals(userId);
  if (bell && !items.length) nothing.set(key, { rang: bell.rang, until: (Math.floor(Date.now() / 1800_000) + 1) * 1800_000 });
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
