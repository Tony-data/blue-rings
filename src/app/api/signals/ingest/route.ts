/**
 * Each watcher (Tony's Mac, Ando's backup PC) posts its new pings here (Authorization: Bearer <watcher key>). Both see
 * the same trades, so a ping is stored and sent once: whichever watcher posts it first; the other copy is a duplicate.
 */
import { after } from "next/server";
import { db } from "@/lib/signals/db";
import { keyOwner } from "@/lib/signals/keys";
import { claimOrder, onNewPing } from "@/lib/signals/autobuy";
import { ring } from "@/lib/signals/bell";
import { sendPing } from "@/lib/signals/phone";
import type { Reason } from "@/lib/signals/pings";
import { isOwn } from "@/lib/signals/prices";
import { autoResearch, researchPing } from "@/lib/signals/research";
import { pendingNote } from "@/lib/signals/rulings";

export const maxDuration = 300; // room for the research brief that runs after the response

const KINDS = new Set(["trade", "cluster"]); // fast moves ("move") are off: only tracked-wallet trades

function str(v: unknown, max = 2000): string | null {
  return typeof v === "string" ? v.slice(0, max) : null;
}
function num(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function reasons(v: unknown): Reason[] {
  if (!Array.isArray(v)) return [];
  return v
    .filter((r): r is [string, string] => Array.isArray(r) && typeof r[0] === "string" && typeof r[1] === "string")
    .slice(0, 20)
    .map(([s, t]) => [(["+", "-"].includes(s) ? s : "") as Reason[0], t.slice(0, 300)]);
}

export async function POST(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const sourceId = num(b.source_id);
  if (b.remove === true && sourceId !== null) {
    // the watcher withdrawing a ping it sent (e.g. a category that's now filtered out)
    const sql = await db();
    const gone = await sql`delete from sig_pings where source_id = ${sourceId} returning id`;
    return Response.json({ removed: gone.length });
  }
  const tradeTs = num(b.trade_ts);
  const kind = str(b.kind, 20);
  const headline = str(b.headline, 500);
  const body = str(b.body, 3000);
  const url = str(b.url, 500);
  if (sourceId === null || tradeTs === null || !kind || !KINDS.has(kind) || !headline || !body || !url ||
      !url.startsWith("https://polymarket.com/")) {
    return Response.json({ error: "missing or invalid fields" }, { status: 400 });
  }
  const why = reasons(b.reasons);
  const fillOk = typeof b.fill_ok === "number" || typeof b.fill_ok === "boolean" ? Boolean(b.fill_ok) : null;
  const waited = typeof b.waited === "number" || typeof b.waited === "boolean" ? Boolean(b.waited) : null;

  const sql = await db();
  const [wallets, side, tokenId] = [str(b.wallets, 500), str(b.side, 10), str(b.token_id, 100)];
  // A watcher that can buy sends a code it made up for this ping. An auto-buy is then handed over already claimed under
  // that code, in this reply, which saves the claim's own round trip (~0.35 s). If the reply is lost the watcher posts
  // again with the same code and still has the order; anyone else's code (or none) doesn't get it.
  const claim = str(b.claim, 64);
  const dedupe = [kind, tokenId, side, tradeTs, wallets].map((x) => x ?? "").join("|");
  // a backup watcher that was off may not know a wallet's earlier buy: hold repeat adds here too, as the Mac does
  const repeat = kind === "trade" && side === "BUY" && tokenId && wallets && !str(b.hold, 200)
    ? ((await sql`select 1 from sig_pings where kind = 'trade' and side = 'BUY' and token_id = ${tokenId}
                  and wallets = ${wallets} and trade_ts < ${tradeTs} limit 1`) as unknown[]).length > 0
    : false;
  const hold = repeat ? "Adding to position: only the first buy per market is approvable" : str(b.hold, 200);
  const rows = (await sql`
    insert into sig_pings (source_id, trade_ts, kind, headline, body, url, wallets, side, outcome, title, price, usd,
      token_id, condition_id, grade, score, reasons, price_now, move_from, move_secs, n_trades, n_wallets, fill_ok, fill_text, hold, dedupe, last_fill, waited, eval_at)
    values (${sourceId}, ${tradeTs}, ${kind}, ${headline}, ${body}, ${url}, ${wallets}, ${side},
      ${str(b.outcome, 200)}, ${str(b.title, 500)}, ${num(b.price)}, ${num(b.usd)}, ${tokenId},
      ${str(b.condition_id, 100)}, ${str(b.grade, 20)}, ${num(b.score)}, ${JSON.stringify(why)}::jsonb, ${num(b.price_now)},
      ${num(b.move_from)}, ${num(b.move_secs)}, ${num(b.n_trades)}, ${num(b.n_wallets)}, ${fillOk}, ${str(b.fill_text, 500)}, ${hold}, ${dedupe}, ${num(b.last_fill)}, ${waited},
      case when ${b.notify === true}::boolean then now() end)
    on conflict do nothing returning id`) as { id: number }[]; // a taken source_id or dedupe: already have it

  const id = rows[0]?.id;
  if (id && !isOwn(wallets) && autoResearch({ kind: kind as "trade", side, hold })) {
    after(() => researchPing(id)); // after the response, so the watcher and the phone ping aren't held up
  }
  // An auto-buy queued for this trade goes straight back to the watcher, so the buyer starts now instead of at its next
  // heartbeat (up to 10 s later). Its claim (api/signals/orders) still makes sure only one watcher buys it.
  type Order = { ping_id: number; token_id: string; price: number | null; last_fill: number | null; waited: boolean | null; wallets: string | null; title: string | null; outcome: string | null; stake?: number | null; claim?: string | null };
  let order: Order | null = null;
  // Stored but never checked (a restarted watcher's silent copy came first, or the check hit an error): this live copy
  // does it. One caller wins the claim; a check that started over 30 s ago and never finished counts as failed.
  const live = id ?? (b.notify === true
    ? ((await sql`update sig_pings set eval_at = now() where (source_id = ${sourceId} or dedupe = ${dedupe})
                    and not eval_done and not notified and received > now() - interval '15 minutes'
                    and (eval_at is null or eval_at < now() - interval '30 seconds') returning id`) as { id: number }[])[0]?.id
    : undefined);
  if (live && b.notify === true) {
    // a buy: check it like the Waiting tab does; buttons only if it passes, and auto-buy (if on) queues it now
    let now = kind === "trade" && side === "BUY" && !hold
      ? await onNewPing(live, num(b.price), wallets, claim).catch(async (err) => { // let the watcher's retry check it again
          await sql`update sig_pings set eval_at = null where id = ${live}`;
          throw err;
        })
      : null;
    if (now && !now.queued && !id) {
      // An earlier try may have stored the order and lost the answer (a database or network error). Only this reply, or the
      // bell it rings below, can still bring it to the buyer: claimed if the caller can buy, else handed on as it is.
      const mine = claim ? await claimOrder(live, claim) : false;
      const [o] = (await sql`select stake from sig_orders where ping_id = ${live} and status = ${mine ? "sending" : "queued"}`) as { stake: number }[];
      if (o) now = { why: null, queued: o.stake, capped: false };
    }
    const note = !now ? hold
      : now.why ? `Can't be approved: ${now.why}`
      : now.queued ? `🤖 Auto-buying $${now.queued}`
      : now.capped ? "Auto-buy's daily cap is used up: Approve to buy it anyway"
      : now.manual ? `${now.manual}: Approve to buy it` : null;
    if (now?.queued && tokenId) order = { ping_id: live, token_id: tokenId, price: num(b.price), last_fill: num(b.last_fill), waited, wallets, title: str(b.title, 500), outcome: str(b.outcome, 200), stake: now.queued, claim };
    after(async () => { // Telegram after the response: two sends take a second the buy shouldn't wait for
      await sql`update sig_pings set eval_done = true where id = ${live}`;
      const ruling = tokenId ? await pendingNote(tokenId).catch(() => null) : null;
      await sendPing({ id: live, kind: kind as "trade", grade: str(b.grade, 20), headline, body, url, reasons: why, hold, side },
        { note: [note, ruling].filter(Boolean).join("\n") || null, approvable: !!now && !now.why && !now.queued });
      await sql`update sig_pings set notified = true, auto_note = ${note} where id = ${live}`;
    });
  } else if (!id && kind === "trade" && side === "BUY") {
    // The other watcher sent this trade first (or this one did and lost the reply): hand over the auto-buy it queued, in
    // case this one is the buyer. Its copy often lands while the first is still being checked, so wait for that: 2.5 s at
    // most, then a heartbeat (10 s) brings the order. A buyer waits 12 s: an order already claimed under its code comes
    // back only here, never in a heartbeat.
    for (const until = Date.now() + (claim ? 12_000 : 2_500); ; await new Promise((r) => setTimeout(r, 50))) {
      const [p] = (await sql`select p.id as ping_id, p.token_id, p.price, p.last_fill, p.waited, p.wallets, p.title, p.outcome, o.stake, o.status, o.claim,
                               p.eval_at is not null and not p.eval_done and not p.notified
                                 and p.eval_at > now() - interval '30 seconds' as checking
                             from sig_pings p left join sig_orders o on o.ping_id = p.id and o.created > now() - interval '15 minutes'
                             where p.source_id = ${sourceId} or p.dedupe = ${dedupe} limit 1`) as
        (Order & { status: string | null; checking: boolean })[];
      if (p?.status === "queued" || (p?.status === "sending" && claim && p.claim === claim)) {
        const won = claim ? await claimOrder(p.ping_id, claim) : false; // no code (an older watcher): it claims by itself
        if (won || !claim)
          order = { ping_id: p.ping_id, token_id: p.token_id, price: p.price, last_fill: p.last_fill, waited: p.waited ?? waited, wallets: p.wallets, title: p.title, outcome: p.outcome, stake: p.stake, claim: won ? claim : null };
      }
      if (!p || p.status || !p.checking || Date.now() > until) break;
    }
  }
  if (id || order) ring(); // open pages refresh; and if the buying computer missed this trade, it hears of the order this way
  return Response.json({ id: id ?? null, duplicate: !id, order });
}
