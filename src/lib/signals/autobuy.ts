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
import { VERIFIED, VERIFIED_STAKE, isVerified, stakeFor } from "./prices";

/** Most auto-buys one outcome gets from verified wallets: at most 2 full buys on one bet. */
export const MAX_PER_OUTCOME = 2;

export type AutoBuy = { on: boolean; cap: number }; // cap: dollars per rolling 24 hours, auto-buys only
// $1,000: in 6 months of backtested auto-buys the busiest day spent $938 (51 days passed $300, which cut recent profit
// from +$4,939 to +$759), so it only stops a runaway bug (signals-quant, 16 Dec 2026)
const DEFAULT: AutoBuy = { on: false, cap: 1000 };

/** Wallets whose pings still come and can be approved, but are never bought without a tap. Matched on the ping's
 * wallet label, any case. Car and eightpenguins (Ando, 18 Dec 2026): under the live rule they lost −3.3% over 758
 * bets Jan–Dec 2026 at $75, negative in both halves (pmt-research/car-eight/RESULT.md). */
export const NO_AUTO_BUY = ["car", "eightpenguins"];
/** Auto-buy skips pings at or above this price (16 Dec 2026, prereg/RULES.md rule a: 90c+ first buys lost money on 280
 *  wallets we don't follow, -3.7% Oct-Dec vs +8.3%). They still ping and Approve still buys them. */
export const AUTO_MAX_PRICE = 0.9;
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
/** Price each ping was really auto-bought at (dollars paid / shares), for the board's "If you bought" box. */
export async function autoFills(ids: number[]): Promise<Record<number, number>> {
  if (!ids.length) return {};
  const sql = await db();
  const rows = (await sql`select ping_id, usd / shares as price from sig_orders
    where via = 'auto' and status = 'filled' and shares > 0 and usd > 0 and ping_id = any(${ids})`) as { ping_id: number; price: number }[];
  return Object.fromEntries(rows.map((r) => [r.ping_id, Number(r.price)]));
}

/** Auto-buy dollars in the last 24 hours, for the daily cap. Counts failures that may still have gone through (no
 *  answer in time, a network error, a claim never reported back: their errors all say "check Polymarket"): round
 *  table #45/#51, an error storm otherwise kept queueing past the cap. */
export async function autoSpent(): Promise<number> {
  const sql = await db();
  const rows = (await sql`
    select o.usd, o.stake from sig_orders o
    where o.via = 'auto' and o.created > now() - interval '1 day'
      and (o.status <> 'failed' or o.error ilike '%check Polymarket%')`) as { usd: number | null; stake: number | null }[];
  // usd 0 = filled but "delayed" (amount not known yet): count the stake, like no amount at all. Orders from before
  // the stake column were all verified wallets'.
  return rows.reduce((s, r) => s + (r.usd || r.stake || VERIFIED_STAKE), 0);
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
export async function onNewPing(pingId: number, price: number | null, wallets: string | null = null):
    Promise<{ why: string | null; queued: number | null; capped: boolean; manual?: string }> {
  const why = await whyNotNow(pingId, { fresh: true });
  if (why) return { why, queued: null, capped: false };
  const a = await autoBuy();
  if (!a.on) return { why: null, queued: null, capped: false };
  if (wallets && NO_AUTO_BUY.includes(wallets.trim().toLowerCase()))
    return { why: null, queued: null, capped: false, manual: `Auto-buy skips ${wallets}` };
  if (price !== null && price >= AUTO_MAX_PRICE)
    return { why: null, queued: null, capped: false, manual: `Auto-buy skips pings at ${Math.round(AUTO_MAX_PRICE * 100)}¢ or more` };
  const stake = stakeFor(price, wallets);
  // Auto-buys per outcome. A verified wallet's ping is bought unless two verified buys already hold that outcome:
  // a second of our wallets agreeing earned +18c / +34c per $1 in Jun-Oct / Oct-Dec backtests, so it is no longer
  // dropped (16 Dec 2026). A trial wallet's ping is bought only if nothing holds the outcome yet, and never blocks a
  // verified buy (trial pings that bought first cost the five ~$1k in the wallet test). Approve still buys by hand.
  const verified = isVerified(wallets), room = verified ? MAX_PER_OUTCOME : 1;
  const sql0 = await db();
  // Trial buys are told apart by their wallet, not their stake: stakes change (20 Dec 2026: $25 -> $5 -> $25).
  const counts = (w: string | null) => !verified || isVerified(w);
  const held = ((await sql0`select p2.wallets from sig_orders o join sig_pings p2 on p2.id = o.ping_id
    where o.via = 'auto' and (o.status <> 'failed' or o.error ilike '%check Polymarket%') and o.ping_id <> ${pingId}
      and p2.token_id = (select token_id from sig_pings where id = ${pingId})`) as { wallets: string | null }[]).filter((h) => counts(h.wallets));
  if (held.length >= room)
    return { why: null, queued: null, capped: false, manual: `Auto-buy already bought this outcome (${held.map((h) => h.wallets ?? "another ping").join(", ")})` };
  if ((await autoSpent()) + stake > a.cap) return { why: null, queued: null, capped: true };
  // Check the cap again and queue in one locked transaction: pings arriving together (Dec 2026 simulation: three at
  // once) each read "spent so far" before any had queued, and all three bought past a $100 cap.
  const sql = await db();
  const [, rows] = (await sql.transaction([
    sql`select pg_advisory_xact_lock(4207)`, // auto-buy queueing, one at a time across every server instance
    sql`insert into sig_orders (ping_id, status, via, stake)
        select ${pingId}, 'queued', 'auto', ${stake}
        where (select coalesce(sum(coalesce(nullif(o.usd, 0), o.stake, ${VERIFIED_STAKE}::double precision)), 0)
               from sig_orders o   -- the same sum as autoSpent()
               where o.via = 'auto' and o.created > now() - interval '1 day'
                 and (o.status <> 'failed' or o.error ilike '%check Polymarket%')) + ${stake} <= ${a.cap}
          and (select count(*) from sig_orders o join sig_pings p on p.id = o.ping_id   -- the same outcome, raced
               where o.via = 'auto' and (o.status <> 'failed' or o.error ilike '%check Polymarket%')
                 and p.token_id = (select token_id from sig_pings where id = ${pingId})
                 and (not ${verified}::boolean or exists (select 1 from unnest(string_to_array(lower(p.wallets), ',')) w where trim(w) = any(${VERIFIED})))) < ${room}
        on conflict do nothing returning ping_id`,
    // the owners' decision: the ping leaves Waiting (no Approve to buy it a second time by hand), done so the helper
    // doesn't open it either (round table #49)
    sql`insert into sig_decisions (ping_id, user_id, status, via, done)
        select ${pingId}, u.id, 'approved', 'auto', now() from sig_users u
        where u.is_admin and exists (select 1 from sig_orders o where o.ping_id = ${pingId} and o.via = 'auto')
        on conflict do nothing`,
  ])) as [unknown, { ping_id: number }[], unknown];
  if (rows.length) return { why: null, queued: stake, capped: false };
  const taken = (await sql`select 1 from sig_orders where ping_id = ${pingId}`).length > 0;
  if (!taken && ((await sql`select p.wallets from sig_orders o join sig_pings p on p.id = o.ping_id where o.via = 'auto'
      and p.token_id = (select token_id from sig_pings where id = ${pingId})`) as { wallets: string | null }[]).filter((h) => counts(h.wallets)).length >= room)
    return { why: null, queued: null, capped: false, manual: "Auto-buy already bought this outcome" };
  return { why: null, queued: null, capped: !taken }; // not queued: someone already approved it, or the cap filled up
}

let lastSweep = 0;

/** About once a minute per server instance; every step is safe to run twice. Settings shows its last run. */
export async function sweep(force = false) { // force: tests, so they needn't wait a minute between runs
  if (!force && Date.now() - lastSweep < 60_000) return;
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
  await watchChecks(watchers);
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

/** Seconds without a finished wallet check, on every watcher still heartbeating, before saying pings have stopped. */
export const STALE_S = 120;

/** Is any heartbeating watcher still checking the wallets? A watcher can keep sending heartbeats while its checks fail
 *  or hang (Polymarket refusing, a stuck loop): the "down" alert stays quiet and nothing pings. Each beat says how long
 *  ago that watcher last finished a check (`ago`, at the beat). null: no watcher is heartbeating (the down alert covers it). */
export function checksStale(watchers: Watchers, now = Date.now() / 1000): boolean | null {
  const live = Object.values(watchers).filter((w) => now - w.at < DOWN_S);
  if (!live.length) return null;
  return !live.some((w) => w.ago !== null
    ? w.ago + (now - w.at) < STALE_S
    : w.started !== null && now - w.started < STALE_S); // just started: its first check is still running
}

async function watchChecks(watchers: Watchers) {
  const stale = checksStale(watchers);
  if (stale === null) return;
  if ((await getSetting("checks_stale")) === null) return setSetting("checks_stale", stale ? "1" : "0"); // first run: no news
  const sql = await db();
  const flipped = await sql`
    insert into sig_settings values ('checks_stale', ${stale ? "1" : "0"})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value
    returning key`; // atomic: only one heartbeat sends the alert
  if (!flipped.length) return;
  const errors = [...new Set(Object.values(watchers).map((w) => w.error).filter(Boolean))].join("; ");
  await telegramAll(stale
    ? `🔴 No pings are coming: the watchers are on but none has checked the wallets for ${STALE_S / 60}+ minutes` +
      (errors ? ` (${errors})` : "") + ". Restart the watcher from Settings."
    : "🟢 Wallet checks are running again: pings are back.");
}
