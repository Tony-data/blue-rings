/**
 * Does everything that has to work, work? One list of faults, used three ways: a Telegram message when it changes
 * (autobuy.ts sweep), the first line of the 11pm report, and GET /api/signals/alive, which a clock outside all of this
 * asks twice a day. The limits come from six months of the wallets' own trades (22 Dec 2026), set so that a healthy
 * system trips none of them for years. No fault is ever about profit: at 1-2 bets a day luck hides a real change for years.
 */
import type { Heartbeat, Watchers } from "@/app/api/signals/heartbeat/route";
import { db, getSetting } from "./db";
import { telegramAll } from "./phone";

export const DOWN_S = 35 * 60; // no heartbeat for this long: that computer is off (they call every half hour at least)
const STALE_S = 120; // a watcher that's on but hasn't finished a wallet check for this long isn't watching
const QUIET_S = 36 * 3600; // longest spell without a ping-size buy, Jun-Dec 2026: about 9 hours, 35 with only the 5 hand-checked
const DRY_S = 10 * 86_400; // about half the orders fill: 10 days without a buy never comes by itself while there's cash for one
const ACCOUNT_S = 3 * 3600; // the buyer sends the account's open orders with every call: several misses in a row isn't a blip
const WALLET_DAYS = 21; // of 12 wallets over six months, only dromedaryy was ever this long without a ping-size buy

export type Facts = {
  now: number;
  autoOn: boolean;
  watchers: Watchers;
  lastPing: number | null; // when the newest ping arrived
  lastBuy: number | null; // the newest fill
  lastTry: { at: number; error: string | null } | null; // the newest order Polymarket answered: filled (no error) or refused
  autoSince: number; // when auto-buy was last switched on (0: before this was kept)
  brokeAt: number; // when cash was last too little for one full buy (cash.ts); 0: never
  ordersRead: number | null; // when the buyer last read the account's open orders (it needs the key and the library)
};
export type Fault = { key: string; text: string };

const at = (t: number) =>
  new Date(t * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit" });
const newest = (ws: Heartbeat[]) => [...ws].sort((a, b) => b.at - a.at)[0];

/** Was it still checking the wallets at its last heartbeat? A watcher can keep sending heartbeats while its checks fail or
 *  hang (Polymarket refusing, a stuck loop). `ago`: seconds since its last finished check; null: none since it started. */
const checking = (w: Heartbeat) => (w.ago ?? w.at - (w.started ?? 0)) < STALE_S;

/** Would the next buy fail the same way? Not if the price moved, it may have gone through, or no computer was there; and
 *  running out of cash has its own message (cash.ts). What's left: a blocked location, a lost key, a changed library. */
export const refused = (error: string) => !/¢|for sale|\bF[AO]K\b|liquidity|not enough cash|check Polymarket|no computer/i.test(error);

export function faults(f: Facts): Fault[] {
  const out: Fault[] = [], all = Object.values(f.watchers), live = all.filter((w) => f.now - w.at < DOWN_S);
  const buyer = live.find((w) => w.autobuy), last = newest(all.filter((w) => w.autobuy));
  if (f.autoOn && !buyer)
    out.push({ key: "auto-buy", text: `Auto-buy is down: ${last ? `${last.host ?? "the buying computer"} hasn't checked in since ${at(last.at)}`
      : "no computer that's on has the Polymarket key"}. Approvals and auto-buys won't go through until it's back.` });
  if (!live.length)
    out.push({ key: "watching", text: `No computer is watching the wallets${all.length ? ` (last one: ${at(newest(all).at)})` : ""}.` });
  else if (!live.some(checking)) {
    const errors = [...new Set(live.map((w) => w.error).filter(Boolean))].join("; ");
    out.push({ key: "wallet checks", text: `No pings are coming: the watchers are on but none has checked the wallets for ${STALE_S / 60}+ minutes` +
      `${errors ? ` (${errors})` : ""}. Restart the watcher from Settings.` });
  } else if (!live.some((w) => w.wallets > 0))
    out.push({ key: "wallet list", text: "No wallets are being watched: the list on the watchers is empty." });
  else if (f.autoOn && buyer?.blocked)
    out.push({ key: "buying", text: `Polymarket takes no new bets from where ${buyer.host ?? "the buying computer"} is now (${buyer.blocked}), so auto-buys and ` +
      "approvals will be refused. The bets we hold aren't affected." });
  else if (f.autoOn && buyer?.blocked === "" && /region/i.test(f.lastTry?.error ?? "")) // the order decides, not the page: 26 Dec 2026
    out.push({ key: "buying", text: `Polymarket refused the last buy because of where ${buyer.host ?? "the buying computer"} is (${at(f.lastTry!.at)}), though its ` +
      "own location page says bets from there are fine. This stays on until a buy really goes through." });
  else if (f.autoOn && buyer && f.lastTry?.error && refused(f.lastTry.error))
    out.push({ key: "buying", text: `The last buy was refused (${at(f.lastTry.at)}): ${f.lastTry.error}. Unless that was about this one market, the next ones will be too.` });
  else if (f.lastPing !== null && f.now - f.lastPing > QUIET_S)
    out.push({ key: "trades", text: `Nothing from any watched wallet since ${at(f.lastPing)}. They are never all quiet for that long, ` +
      "so the trade feeds are probably broken." });
  else if (f.autoOn && buyer && f.lastBuy !== null && f.now - Math.max(f.lastBuy, f.autoSince, f.brokeAt) > DRY_S) // whatever the reason
    out.push({ key: "buying", text: `Nothing bought for ${Math.floor((f.now - f.lastBuy) / 86_400)} days, though auto-buy is on and pings are coming. ` +
      "That hardly ever happens by itself: look at the notes on the last pings." });
  if (buyer && buyer.started !== null && f.now - buyer.started > ACCOUNT_S && f.ordersRead !== null && f.now - f.ordersRead > ACCOUNT_S)
    out.push({ key: "Polymarket account", text: `${buyer.host ?? "The buying computer"} can't read its Polymarket account since ${at(f.ordersRead)}: ` +
      "the next buy will probably fail (the key, its network, or Polymarket's library)." });
  const failed = live.filter((w) => w.updateError);
  if (failed.length)
    out.push({ key: "update", text: `The last update didn't take on ${failed.map((w) => `${w.host ?? "a watcher"}: ${w.updateError}`).join("; ")}` });
  return out;
}

/** Each watcher's latest heartbeat, by host; ones silent for a week are left out. */
export async function watchers(): Promise<Watchers> {
  const sql = await db();
  const rows = (await sql`select value from sig_settings where key like 'watcher:%'`) as { value: string }[];
  const all = rows.map((r) => JSON.parse(r.value) as Heartbeat).filter((w) => Date.now() / 1000 - w.at < 7 * 86_400);
  return Object.fromEntries(all.map((w) => [w.host ?? "watcher", w]));
}

export async function facts(): Promise<Facts> {
  const sql = await db();
  const [ws, settings, [ping], [buy], [tried]] = (await Promise.all([
    watchers(),
    sql`select key, value from sig_settings where key in ('auto_buy', 'open_orders', 'broke_at')`,
    sql`select extract(epoch from received)::float as t from sig_pings order by id desc limit 1`,
    sql`select extract(epoch from max(updated))::float as t from sig_orders where status = 'filled'`,
    sql`select extract(epoch from updated)::float as at, case when status = 'failed' then error end as error from sig_orders
        where status = 'filled' or (status = 'failed' and coalesce(error, '') !~* '¢|for sale|not enough cash|check Polymarket|no computer')
        order by updated desc limit 1`, // one that never got an answer from Polymarket doesn't say whether the next will be refused
  ])) as [Watchers, { key: string; value: string }[], { t: number }[], { t: number | null }[], NonNullable<Facts["lastTry"]>[]];
  const get = (key: string) => JSON.parse(settings.find((s) => s.key === key)?.value ?? "{}");
  return { now: Date.now() / 1000, watchers: ws, autoOn: !!get("auto_buy").on, lastPing: ping?.t ?? null,
    lastBuy: buy?.t ?? null, lastTry: tried ?? null, autoSince: get("auto_buy").since ?? 0, brokeAt: Number(get("broke_at")) || 0, ordersRead: get("open_orders").at ?? null };
}

/** One message when something breaks, one when it works again. */
export async function tellFaults(f: Facts) {
  const now = faults(f), keys = now.map((x) => x.key).join(", "), was = await getSetting("faults");
  if (was === keys) return;
  const sql = await db();
  const won = await sql`
    insert into sig_settings values ('faults', ${keys})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value
    returning key`; // atomic: only one server instance tells
  if (!won.length || was === null) return; // someone else told, or the first look ever: no news
  const before = was.split(", "), fresh = now.filter((x) => !before.includes(x.key));
  const over = before.filter((k) => k && !now.some((x) => x.key === k));
  await telegramAll([...fresh.map((x) => `🔴 ${x.text}`), ...(over.length ? [`🟢 Working again: ${over.join(", ")}.`] : [])].join("\n\n"));
}

/** What isn't working, for the outside clock (api/signals/alive): the faults, and the two things Telegram can't tell. */
export async function broken(reportDue: string): Promise<string[]> {
  const f = await facts();
  await tellFaults(f); // with both computers off no heartbeat runs the sweep, so this is what tells
  const phone = await getSetting("phone_error"), reported = await getSetting("report_day");
  return [...faults(f).map((x) => x.key).filter((k) => k !== "update"), // a failed update leaves the old code running
    ...(phone ? ["Telegram"] : []), ...(reported !== null && reported < reportDue ? ["daily report"] : [])];
}

/** The first line of the 11pm report. */
export async function healthLine(): Promise<string> {
  const f = await facts(), bad = faults(f), all = Object.values(f.watchers), live = all.filter((w) => f.now - w.at < DOWN_S);
  const sql = await db();
  const quiet = (await sql`
    select w.label, floor((${f.now} - coalesce(max(p.trade_ts), (w.profile->>'last_trade')::float, extract(epoch from w.added))) / 86400)::int as days
    from sig_wallets w left join sig_pings p on p.wallets = w.label and p.kind = 'trade' and p.side = 'BUY'
    where w.state = 'active' group by w.id`) as { label: string; days: number }[];
  const notes = [
    ...(f.now - f.brokeAt < DOWN_S ? ["not enough cash for a full buy: those fail until bets pay out or money is added"] : []),
    ...all.filter((w) => !live.includes(w) && !w.autobuy).map((w) => `backup ${w.host ?? "watcher"} off since ${at(w.at)}`),
    ...live.filter((w) => w.error).map((w) => `${w.host ?? "a watcher"}: ${w.error}`),
    ...live.filter((w) => w.feedError).map((w) => `fast feed on ${w.host ?? "a watcher"}: ${w.feedError}`),
    ...quiet.filter((w) => w.days >= WALLET_DAYS).map((w) => `${w.label} quiet for ${w.days} days`),
  ];
  return (bad.length ? `⚠️ Needs a look: ${bad.map((b) => b.text).join(" ")}`
    : `✅ Everything works: ${f.autoOn ? `${live.find((w) => w.autobuy)?.host} is buying` : "auto-buy is switched OFF"}, ${live.length} watching ${Math.max(0, ...live.map((w) => w.wallets))} wallets, ` +
      `last ping ${f.lastPing ? at(f.lastPing) : "never"}, last buy ${f.lastBuy ? at(f.lastBuy) : "never"}.`) + (notes.length ? `\nTo know: ${notes.join("; ")}.` : "");
}

// self-check of the faults: npx tsx src/lib/signals/health.ts
if (process.argv[1]?.endsWith("health.ts")) {
  const now = 1_800_000_000, H = 3600;
  const beat = (o: Partial<Heartbeat>): Heartbeat => ({ at: now - 5, ago: 1, error: null, wallets: 12, version: "abc", started: now - 90 * H,
    updateError: null, host: "PC", autobuy: false, autobuyError: null, feedError: null, ...o });
  const mac = (o: Partial<Heartbeat> = {}) => beat({ host: "Mac", autobuy: true, ...o }), off = { at: now - 36 * 60 };
  const keys = (watchers: Heartbeat[], o: Partial<Facts> = {}) => faults({ now, autoOn: true, lastPing: now - H, lastBuy: now - 60 * H, lastTry: null, autoSince: 0, brokeAt: 0, ordersRead: now - 20,
    watchers: Object.fromEntries(watchers.map((w) => [w.host, w])), ...o }).map((f) => f.key).join(", ");
  const is = (got: string, want: string) => console.assert(got === want, `got "${got}", want "${want}"`);
  is(keys([mac(), beat({})]), "");
  is(keys([mac(), beat(off)]), ""); // the backup being off is no fault, only a line in the report
  is(keys([mac({ feedError: "deaf" })]), "");
  is(keys([mac({ started: now - 60, ago: null })], { ordersRead: now - 9 * H }), ""); // just started: give it time
  is(keys([mac({ at: now - 31 * 60 })]), ""); // calling on the half hour, a little late
  is(keys([mac(off), beat({})]), "auto-buy");
  is(keys([mac(off), beat({})], { autoOn: false }), "");
  is(keys([mac({ autobuy: false }), beat({})]), "auto-buy"); // on, but its key is gone: said nothing before
  is(keys([beat({})]), "auto-buy"); // off for over a week: its entry is dropped
  is(keys([mac(off), beat(off)]), "auto-buy, watching");
  is(keys([]), "auto-buy, watching");
  is(keys([mac({ ago: 300 }), beat({ ago: null, error: "refused" })]), "wallet checks");
  is(keys([mac({ ago: 300 }), beat({})]), ""); // the other one is still pinging
  is(keys([mac({ wallets: 0 }), beat({ wallets: 0 })]), "wallet list");
  is(keys([mac()], { lastPing: now - 35 * H }), "");
  is(keys([mac()], { lastPing: now - 37 * H }), "trades");
  is(keys([mac()], { lastBuy: now - 200 * H }), "");
  is(keys([mac()], { lastBuy: now - 241 * H }), "buying");
  is(keys([mac()], { lastBuy: now - 900 * H, autoSince: now - H }), ""); // auto-buy was off for a month
  is(keys([mac()], { lastBuy: now - 900 * H, brokeAt: now - H }), ""); // out of cash until an hour ago: that has its own message
  is(keys([mac()], { lastBuy: now - 900 * H, brokeAt: now - 241 * H }), "buying");
  const tried = (error: string | null) => keys([mac()], { lastTry: { at: now - H, error } });
  is(tried("RequestRejectedError: Trading restricted in your region"), "buying"); // 21 Dec 2026: told once, at night, then two days of silence
  is(keys([mac({ blocked: "XX" }), beat({ blocked: "AU" })]), "buying"); // the buyer's place counts, not the backup's
  is(keys([mac({ blocked: "" }), beat({ blocked: "AU" })]), "");
  is(keys([mac({ blocked: "XX" })], { autoOn: false }), "");
  is(keys([mac({ blocked: "" })], { lastTry: { at: now - H, error: "RequestRejectedError: Trading restricted in your region" } }), "buying"); // its location page says fine, the order says no
  is(keys([mac({ blocked: "" })], { lastTry: { at: now - H, error: null } }), ""); // a buy went through again
  for (const fine of [null, "price is over 38¢ (ping was 33.1¢ + 5¢) or not enough for sale there", "not enough cash in the account for $75",
    "Polymarket didn't answer within 20s; it may still go through, check Polymarket", "no computer with the Polymarket key picked it up within 15 minutes"])
    is(tried(fine), "");
  is(keys([mac()], { ordersRead: now - 4 * H }), "Polymarket account");
  is(keys([mac({ updateError: "Update abc undone" }), beat({})]), "update");
  console.log("health self-check done");
}
