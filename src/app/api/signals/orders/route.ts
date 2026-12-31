/**
 * Auto-buy. Approving a ping queues one buy (stake: prices.ts stakeFor) (sig_orders, one row per ping, whoever approved). Watcher heartbeats
 * get the queue back; a watcher with the Polymarket key claims an order here ("sending") before it buys, so two
 * computers can never buy the same ping, then reports the fill ("filled") or why it didn't ("failed"). Both of you
 * get a Telegram note either way.
 */
import { claimOrder } from "@/lib/signals/autobuy";
import { db } from "@/lib/signals/db";
import { keyOwner } from "@/lib/signals/keys";
import { telegramAll } from "@/lib/signals/phone";
import { whyFailed } from "@/lib/signals/prices";

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const text = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : null);
const cents = (p: number) => `${(p * 100).toFixed(1)}¢`;

export async function POST(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const pingId = num(b.ping_id);
  if (pingId === null) return Response.json({ error: "ping_id required" }, { status: 400 });
  const sql = await db();

  if (b.status === "sending") return Response.json({ ok: await claimOrder(pingId, text(b.claim, 64)) });
  if (b.status !== "filled" && b.status !== "failed") return Response.json({ error: "bad status" }, { status: 400 });
  const [usd, shares, ask] = [num(b.usd), num(b.shares), num(b.book_ask)];
  // the buyer's clock at each step ({seen, posted, answered, sent, filled}, seconds): where a slow buy waited
  const steps = b.stages && typeof b.stages === "object" ? Object.entries(b.stages).filter(([k, v]) => k.length < 20 && num(v) !== null).slice(0, 10) : [];
  const stages = steps.length ? JSON.stringify(Object.fromEntries(steps)) : null;
  const rows = (await sql`
    update sig_orders o set status = ${b.status}, usd = ${usd}, shares = ${shares}, order_id = ${text(b.order_id, 100)},
      error = ${text(b.error, 300)}, updated = now(),
      ask_at_buy = coalesce(${ask !== null && ask > 0 && ask < 1 ? ask : null}, o.ask_at_buy),
      stages = coalesce(${stages}::jsonb, o.stages)
    from sig_pings p where o.ping_id = ${pingId} and p.id = o.ping_id
      and (o.status = 'sending' or (${b.status} = 'filled' and o.status = 'failed')) -- a late fill beats "no answer"
    returning p.title, p.outcome, p.url, p.price, p.last_fill, p.waited, p.wallets, o.via`) as
    { title: string | null; outcome: string | null; url: string; price: number | null; last_fill: number | null; waited: boolean | null; wallets: string | null; via: string | null }[];
  const p = rows[0];
  if (p) {
    const what = `${p.outcome ?? "?"} · ${p.title ?? ""}`.trim();
    await telegramAll(b.status === "filled"
      ? usd && shares
        ? `💸 ${p.via === "auto" ? "Auto-bought" : "Bought"} $${usd.toFixed(2)} of ${what} at ${cents(usd / shares)}` +
          (p.price !== null ? ` (ping ${cents(p.price)}, ${usd / shares >= p.price ? "+" : "−"}${cents(Math.abs(usd / shares - p.price))})` : "") +
          ` · ${shares.toFixed(1)} shares\n${p.url}`
        : `💸 Order sent for ${what}: Polymarket is still matching it, check the position.\n${p.url}`
      : `⚠️ Didn't buy ${what}: ${whyFailed(text(b.error, 300), p.price, ask, p.waited, p.wallets, p.last_fill)}\n${p.url}`);
  }
  return Response.json({ ok: !!p });
}
