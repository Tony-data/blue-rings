/**
 * Fully automatic buying, and keeping Telegram tidy. A new buy ping that passes every Waiting check (whyNotNow) is
 * queued for the watcher with the Polymarket key straight away when an owner has switched auto-buy on, up to a daily
 * cap; nobody has to tap. sweep() runs from watcher heartbeats about once a minute: it expires Telegram messages
 * older than the 15-minute window, fails orders no computer picked up, and says when the buying computer goes
 * offline or comes back.
 */
import type { Watchers } from "@/app/api/signals/heartbeat/route";
import { db, getSetting, setSetting } from "./db";
import { closeMessage, telegramAll } from "./phone";
import { whyNotNow } from "./pings";
import { stakeFor } from "./prices";

export type AutoBuy = { on: boolean; cap: number }; // cap: dollars per rolling 24 hours, auto-buys only
const DEFAULT: AutoBuy = { on: false, cap: 300 };
const WINDOW_S = 15 * 60; // same as MAX_AGE_S in prices.ts: a ping older than this is nothing to act on
const DOWN_S = 5 * 60;

export async function autoBuy(): Promise<AutoBuy> {
  const raw = await getSetting("auto_buy");
  return raw ? { ...DEFAULT, ...(JSON.parse(raw) as Partial<AutoBuy>) } : DEFAULT;
}

export async function saveAutoBuy(a: AutoBuy) {
  await setSetting("auto_buy", JSON.stringify(a));
}

/** Dollars auto-bought in the last 24 hours: fills at what they cost, queued ones at their stake. */
export async function autoSpent(): Promise<number> {
  const sql = await db();
  const rows = (await sql`
    select o.usd, p.price from sig_orders o join sig_pings p on p.id = o.ping_id
    where o.via = 'auto' and o.status <> 'failed' and o.created > now() - interval '1 day'`) as { usd: number | null; price: number | null }[];
  return rows.reduce((s, r) => s + (r.usd ?? stakeFor(r.price)), 0);
}

/** Is a computer with the Polymarket key checking in? (It buys queued orders within ~10 seconds.) */
export async function buyerLive(withinS = 120): Promise<boolean> {
  const watchers: Watchers = JSON.parse((await getSetting("watchers")) ?? "{}");
  return Object.values(watchers).some((w) => w.autobuy && Date.now() / 1000 - w.at < withinS);
}

/**
 * For a ping the website just stored: can it be approved right now, and if auto-buy is on, queue it.
 * `why`: the reason it can't be approved (no buttons on Telegram), or null. `queued`: the stake auto-buy queued.
 * `capped`: it passed but the daily cap is used up, so it waits for a tap.
 */
export async function onNewPing(pingId: number, price: number | null): Promise<{ why: string | null; queued: number | null; capped: boolean }> {
  const why = await whyNotNow(pingId);
  if (why) return { why, queued: null, capped: false };
  const a = await autoBuy();
  if (!a.on) return { why: null, queued: null, capped: false };
  const stake = stakeFor(price);
  if ((await autoSpent()) + stake > a.cap) return { why: null, queued: null, capped: true };
  const sql = await db();
  const rows = await sql`insert into sig_orders (ping_id, status, via) values (${pingId}, 'queued', 'auto')
                         on conflict do nothing returning ping_id`;
  return { why: null, queued: rows.length ? stake : null, capped: false };
}

let lastSweep = 0;

/** About once a minute per server instance; every step is safe to run twice. Settings shows its last run. */
export async function sweep() {
  if (Date.now() - lastSweep < 60_000) return;
  lastSweep = Date.now();
  try {
    await sweepOnce();
    await setSetting("sweep", JSON.stringify({ at: Date.now() / 1000, error: null }));
  } catch (err) {
    await setSetting("sweep", JSON.stringify({ at: Date.now() / 1000, error: String(err).slice(0, 300) }));
    throw err;
  }
}

async function sweepOnce() {
  const sql = await db();
  const cutoff = Math.floor(Date.now() / 1000) - WINDOW_S; // trade_ts is a whole-second bigint

  // 1. Telegram messages still showing Approve after the window: edit them to "Expired" (no buttons). Only undecided
  //    buy pings from the last 2 days (Telegram can't edit older ones); a decided message was already edited.
  const stale = (await sql`
    select m.ping_id, m.user_id from sig_tg_messages m join sig_pings p on p.id = m.ping_id
    where not m.closed and p.kind = 'trade' and p.side = 'BUY' and p.hold is null
      and p.trade_ts < ${cutoff} and p.trade_ts > ${cutoff - 2 * 86_400}
      and not exists (select 1 from sig_decisions d where d.ping_id = m.ping_id and d.user_id = m.user_id)
    order by p.trade_ts desc limit 25`) as { ping_id: number; user_id: number }[];
  for (const m of stale) await closeMessage(m.ping_id, m.user_id, "⌛ Expired: over 15 minutes old");

  // 2. Orders no computer bought within the window: say so instead of letting them vanish.
  const dropped = (await sql`
    update sig_orders o set status = 'failed', error = 'no computer with the Polymarket key picked it up within 15 minutes',
      updated = now()
    from sig_pings p where p.id = o.ping_id and o.status = 'queued' and o.created < now() - interval '15 minutes'
    returning p.title, p.outcome, p.url`) as { title: string | null; outcome: string | null; url: string }[];
  for (const p of dropped)
    await telegramAll(`⚠️ Didn't buy ${p.outcome ?? "?"} · ${p.title ?? ""}: the buying computer was offline for 15 minutes.\n${p.url}`);

  // 2b. Orders a computer claimed but never reported on (asleep, crashed, lost its connection): don't leave them showing
  //     "Buying now" forever. Not matched against the account's trades: a buy by hand in the same market would look
  //     the same (15 Dec 2026: Ando bought the ping's market by hand while the claimed auto-buy never ran).
  const unknown = (await sql`
    update sig_orders o set status = 'failed', updated = now(),
      error = 'the buying computer took the order but never reported back: check Polymarket before assuming it bought'
    from sig_pings p where p.id = o.ping_id and o.status = 'sending' and o.updated < now() - interval '10 minutes'
    returning p.title, p.outcome, p.url`) as { title: string | null; outcome: string | null; url: string }[];
  for (const p of unknown)
    await telegramAll(`⚠️ Not sure ${p.outcome ?? "?"} · ${p.title ?? ""} was bought: the buying computer took the order 10+ minutes ago ` +
      `and never reported back. Check Polymarket before counting on it.\n${p.url}`);

  // 3. The buying computer went quiet, or came back. Only once a watcher has ever said it buys.
  const watchers: Watchers = JSON.parse((await getSetting("watchers")) ?? "{}");
  const buyers = Object.values(watchers).filter((w) => w.autobuy);
  if (!buyers.length) return;
  const down = !buyers.some((w) => Date.now() / 1000 - w.at < DOWN_S);
  if ((await getSetting("autobuy_down")) === null) return setSetting("autobuy_down", down ? "1" : "0"); // first run: no news
  const flipped = await sql`
    insert into sig_settings values ('autobuy_down', ${down ? "1" : "0"})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value
    returning key`; // atomic: only one heartbeat sends the alert
  if (!flipped.length) return;
  const last = buyers.sort((x, y) => y.at - x.at)[0];
  const when = new Date(last.at * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit" });
  await telegramAll(down
    ? `🔴 Auto-buy is down: ${last.host ?? "the buying computer"} hasn't checked in since ${when}. Approvals and auto-buys won't go through until it's back.`
    : `🟢 Auto-buy is back: ${last.host ?? "the buying computer"} is checking in again.`);
}
