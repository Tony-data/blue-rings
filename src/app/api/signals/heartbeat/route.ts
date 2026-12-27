/**
 * Are the watchers alive? Each POSTs here (watcher key) on the half hour, when a ping is coming and when the bell rings
 * (lib/signals/bell.ts); signed-in pages GET it for the status badge.
 */
import { currentUser } from "@/lib/signals/auth";
import { db, getSetting, setSetting } from "@/lib/signals/db";
import { keyOwner } from "@/lib/signals/keys";
import { maybeSendReport } from "@/lib/signals/report";
import { snapshotPnl } from "@/lib/signals/account";
import { sweep } from "@/lib/signals/autobuy";
import { checkExits } from "@/lib/signals/exits";
import { checkCash } from "@/lib/signals/cash";
import { checkRulings } from "@/lib/signals/rulings";
import { after } from "next/server";

export type Heartbeat = {
  at: number; ago: number | null; error: string | null; wallets: number;
  version: string | null; started: number | null; updateError: string | null; // running commit, start, last update failure
  host: string | null; // which computer: Tony's Mac or Ando's backup PC
  autobuy?: boolean | null; // this computer has the Polymarket key, so it buys approved pings (null: too old to say)
  autobuyError?: string | null; // why its last auto-buy failed, if it did
  blocked?: string | null; // the country Polymarket sees it in, if no new bets are taken from there; "": they are; null: not known
  feedError?: string | null; // its fast feed (Polygon) is deaf or down: pings still come, ~5 s later
};
/** The latest heartbeat from each watcher, by host (lib/signals/health.ts watchers()). */
export type Watchers = Record<string, Heartbeat>;

const text = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : null);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function POST(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const beat: Heartbeat = {
    at: Date.now() / 1000,
    ago: num(b.ago),
    error: typeof b.error === "string" && b.error ? b.error.slice(0, 200) : null,
    wallets: num(b.wallets) ?? 0,
    version: text(b.version, 20),
    started: num(b.started),
    updateError: text(b.update_error, 300),
    host: text(b.host, 60),
    autobuy: typeof b.autobuy === "boolean" ? b.autobuy : null,
    autobuyError: text(b.autobuy_error, 200),
    blocked: typeof b.blocked === "string" ? b.blocked.slice(0, 2) : null,
    feedError: text(b.feed_error, 200),
  };
  // "heartbeat" is the freshest from any watcher (the Live badge: live if either is); "watcher:<host>" keeps each one, in
  // its own row: they call in the same second, and one shared row lost one of the two
  await setSetting("heartbeat", JSON.stringify(beat));
  await setSetting(`watcher:${beat.host ?? "watcher"}`, JSON.stringify(beat));
  if (Array.isArray(b.open_orders)) { // the buyer sends the account's resting orders with its calls (needs its key)
    const orders = b.open_orders.slice(0, 50).flatMap((o: Record<string, unknown>) =>
      typeof o?.token_id === "string" && num(o.price) !== null && num(o.size) !== null
        ? [{ id: text(o.id, 100), token_id: o.token_id.slice(0, 100), side: text(o.side, 10), price: num(o.price),
             size: num(o.size), matched: num(o.matched) ?? 0, outcome: text(o.outcome, 100), created: text(o.created, 40) }]
        : []);
    await setSetting("open_orders", JSON.stringify({ at: beat.at, host: beat.host, orders }));
  }
  after(() => maybeSendReport().catch((err) => console.error("daily report failed", err))); // 11pm Sydney
  after(() => sweep().catch((err) => console.error("auto-buy sweep failed", err))); // expire, drop, down/back alerts
  after(() => checkExits().catch((err) => console.error("exit check failed", err))); // a wallet we copied got out
  after(() => checkCash().catch((err) => console.error("cash check failed", err))); // before buys start failing
  after(() => checkRulings().catch((err) => console.error("rulings check failed", err))); // warnings, rulings, disputes
  after(() => snapshotPnl().catch((err) => console.error("P&L snapshot failed", err))); // hourly, for the board's curve
  // approved pings waiting to be bought: a watcher with the Polymarket key claims and buys them (api/signals/orders)
  const sql = await db();
  const orders = await sql`
    select p.id as ping_id, p.token_id, p.price, p.last_fill, p.waited, p.wallets, p.title, p.outcome, o.stake from sig_orders o join sig_pings p on p.id = o.ping_id
    where o.status = 'queued' and o.created > now() - interval '15 minutes' order by o.created limit 20`;
  // an owner pressed "Update & restart watcher": the Mac acts on a request newer than its own start
  return Response.json({ ok: true, restart: Number(await getSetting("restart_request")) || null, orders });
}

export async function GET() {
  if (!(await currentUser())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const sql = await db();
  const [raw, rows] = await Promise.all([getSetting("heartbeat"), sql`select max(id) as latest from sig_pings`]);
  const latest = (rows[0]?.latest as number | null) ?? null;
  return Response.json(
    { now: Date.now() / 1000, beat: raw ? (JSON.parse(raw) as Heartbeat) : null, latest }, // latest: newest ping id
    { headers: { "Cache-Control": "no-store" } },
  );
}
