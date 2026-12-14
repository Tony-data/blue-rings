/** The Mac watcher posts each new ping here (Authorization: Bearer <watcher key>). Stored once; sent to phones if asked. */
import { after } from "next/server";
import { db } from "@/lib/signals/db";
import { keyOwner } from "@/lib/signals/keys";
import { sendPing } from "@/lib/signals/phone";
import type { Reason } from "@/lib/signals/pings";
import { autoResearch, researchPing } from "@/lib/signals/research";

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

  const sql = await db();
  const rows = (await sql`
    insert into sig_pings (source_id, trade_ts, kind, headline, body, url, wallets, side, outcome, title, price, usd,
      token_id, condition_id, grade, score, reasons, price_now, move_from, move_secs, n_trades, n_wallets, fill_ok, fill_text, hold)
    values (${sourceId}, ${tradeTs}, ${kind}, ${headline}, ${body}, ${url}, ${str(b.wallets, 500)}, ${str(b.side, 10)},
      ${str(b.outcome, 200)}, ${str(b.title, 500)}, ${num(b.price)}, ${num(b.usd)}, ${str(b.token_id, 100)},
      ${str(b.condition_id, 100)}, ${str(b.grade, 20)}, ${num(b.score)}, ${JSON.stringify(why)}::jsonb, ${num(b.price_now)},
      ${num(b.move_from)}, ${num(b.move_secs)}, ${num(b.n_trades)}, ${num(b.n_wallets)}, ${fillOk}, ${str(b.fill_text, 500)}, ${str(b.hold, 200)})
    on conflict (source_id) do nothing returning id`) as { id: number }[];

  const id = rows[0]?.id;
  if (id && autoResearch({ kind: kind as "trade", side: str(b.side, 10), hold: str(b.hold, 200) })) {
    after(() => researchPing(id)); // after the response, so the watcher and the phone ping aren't held up
  }
  if (id && b.notify === true) {
    await sendPing({ id, kind: kind as "trade", grade: str(b.grade, 20), headline, body, url, reasons: why, hold: str(b.hold, 200), side: str(b.side, 10) });
    await sql`update sig_pings set notified = true where id = ${id}`;
  }
  return Response.json({ id: id ?? null, duplicate: !id });
}
