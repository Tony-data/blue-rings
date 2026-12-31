/** Server only: the shared trading account's real P&L from Polymarket, live, plus hourly snapshots for the curve. */
import { cache } from "react";
import { db, getSetting, setSetting } from "./db";
import { getJson } from "./pmfetch";
import { staleAt } from "./pmfetch";
export { staleAt };

export const ACCOUNT = "0x1bbb8ac23b6a3c668a680ff0de8f4ad80157f958"; // the trading account (a public address)
const API = "https://data-api.polymarket.com/v2";

// shared 20 s cache with a last-good fallback (pmfetch): open boards were tripping Polymarket's rate limit (HTTP 429)
const get = (path: string) => getJson(`${API}/${path}`) as Promise<{ data?: never[] }>;

/** Why the last read of the account failed, for the board's "can't be read" line (null: it worked). */
export let lastError: string | null = null;

export type Pos = {
  token_id: string; condition_id?: string; title: string; outcome: string; current_price: number; current_size: number;
  current_value: number; total_pnl: number; entry_fees_usdc: number | null;
  avg_price: number; status: string; slug: string | null; event_slug: string | null; total_cost_usdc: number | null;
  realized_pnl: number | null; total_size: number | null; last_event_at: number | null; first_entry_at: number | null; end_date?: string | null; // status: OPEN, CLOSED, or REDEEMABLE
  // (finished, shares still here: a lost bet stays that way for good, as nobody cashes in nothing. Asking for OPEN gives these too)
};
export type Trade = { side: string; token_id: string; price: number; size: number; timestamp: number; title: string; outcome: string };

/** When the saved copy the board is showing was read (ms), or null when Polymarket answered. */
export let savedAt: number | null = null;
const SAVED_KEY = "account_positions", SAVE_EVERY_MS = 5 * 60_000, SAVED_MAX_MS = 12 * 3600_000;
let lastSave = 0;

/** Every position, or the last copy saved in the database (12 hours at most) while Polymarket refuses: a new server has
 *  nothing in memory to fall back on. Board only: the daily report and the saved P&L curve use accountPositions(). */
const boardPositions = cache(async (): Promise<Pos[]> => {
  try {
    const all = await accountPositions();
    savedAt = null;
    if (!staleAt && Date.now() - lastSave > SAVE_EVERY_MS) {
      lastSave = Date.now();
      await setSetting(SAVED_KEY, JSON.stringify({ at: lastSave, all })).catch(() => {}); // only a fallback
    }
    return all;
  } catch (err) {
    const got = JSON.parse((await getSetting(SAVED_KEY)) ?? "null") as { at: number; all: Pos[] } | null;
    if (!got || Date.now() - got.at > SAVED_MAX_MS) throw err;
    savedAt = got.at;
    return got.all;
  }
});

/** Every position the account has held (open and closed). */
export const accountPositions = cache(async (): Promise<Pos[]> => {
  // ponytail: first 500 of each kind; page with next_cursor if the account ever holds more
  try {
    const [open, closed] = await Promise.all([
      get(`positions?user=${ACCOUNT}&status=OPEN&limit=500`),
      get(`positions?user=${ACCOUNT}&status=CLOSED&limit=500`),
    ]);
    lastError = null;
    return [...(open.data ?? []), ...(closed.data ?? [])];
  } catch (err) {
    lastError = err instanceof Error ? `${err.name === "TimeoutError" ? "timed out" : err.message}` : String(err);
    console.error("account positions", err);
    throw err;
  }
});

/** What the account is worth, cash + open bets at today's prices: a bet's size follows it (prices.ts stakeFor). Saved by cash.ts
 *  with the watchers' calls, every half hour at least. If it can't be read the last value stands for a day, then null. */
export async function accountValue(): Promise<number | null> {
  const v = JSON.parse((await getSetting("account_value")) ?? "null") as { at: number; usd: number } | null;
  return v && Date.now() - v.at < 86_400_000 ? v.usd : null;
}

/** The account's own fills, newest first (maker and taker). */
export const accountTrades = cache(async (): Promise<Trade[]> => {
  // ponytail: last 500 fills; page with next_cursor once a day ever has more
  return (await get(`trades?user=${ACCOUNT}&taker_only=false&limit=500`)).data ?? [];
});

export type Bought = { usd: number; pnl: number | null };

/** What the account really bought of each ping's outcome within an hour of the ping (by hand or auto-buy), with its P&L
 *  after entry fees. Pings with no such buy are left out; null when Polymarket can't be read. Without the hour a ping
 *  whose buy failed showed another ping's buy of a day later as its own (20 Dec 2026, "Bought $5.31"). */
export async function boughtFor(pings: { id: number; tokenId: string | null; tradeTs: number }[]): Promise<Record<number, Bought> | null> {
  try {
    const [trades, positions] = await Promise.all([accountTrades(), boardPositions()]);
    const out: Record<number, Bought> = {};
    for (const p of pings) {
      const buys = trades.filter((t) => t.side === "BUY" && t.token_id === p.tokenId && t.timestamp >= p.tradeTs && t.timestamp < p.tradeTs + 3600);
      if (!buys.length) continue;
      const usd = buys.reduce((s, t) => s + t.size * t.price, 0), shares = buys.reduce((s, t) => s + t.size, 0);
      const pos = positions.find((x) => x.token_id === p.tokenId);
      const held = pos?.current_size || pos?.total_size; // closed: current_size is 0
      const fee = pos?.entry_fees_usdc && held ? (pos.entry_fees_usdc * shares) / held : 0;
      out[p.id] = { usd, pnl: pos ? shares * pos.current_price - usd - fee : null };
    }
    return out;
  } catch {
    return null;
  }
}

/** Nothing sold yet: total_cost_usdc is what the whole bet cost, fees included. */
const untouched = (p: Pos) => p.total_cost_usdc != null && p.current_size === p.total_size;

/** A position's P&L after the fees paid to enter it. Closed: Polymarket folds them into avg_price, so realized_pnl already
 *  has them (Millennium 2027: 991.72 paid out - 807.80 bought - 7.49 fee = +176.43 = realized_pnl). Nothing sold: worth now
 *  less what it cost. Partly sold: total_pnl leaves the fees out. */
export const netPnl = (p: Pos) =>
  p.status === "CLOSED" ? (p.realized_pnl ?? p.total_pnl ?? 0)
    : untouched(p) ? p.current_value - p.total_cost_usdc!
    : (p.total_pnl ?? 0) - (p.entry_fees_usdc ?? 0);

const marketUrl = (p: Pos) =>
  p.event_slug ? `https://polymarket.com/event/${p.event_slug}${p.slug ? `/${p.slug}` : ""}` : "https://polymarket.com/portfolio";

/** Profit so far: every position at today's prices, less entry fees. Null when Polymarket can't be read. */
export async function livePnl(): Promise<number | null> {
  return accountPositions().then(total, () => null);
}

const total = (ps: Pos[]) => ps.reduce((s, p) => s + netPnl(p), 0);

/** The P&L for the board, with the time it was read. */
export async function livePoint(): Promise<{ t: number; v: number } | null> {
  try {
    // ponytail: exit fees on positions sold early aren't in entry_fees_usdc; add them if we start selling
    const v = total(await boardPositions());
    return { t: (savedAt ?? Date.now()) / 1000, v };
  } catch {
    return null;
  }
}

/** Called from watcher heartbeats: saves the live P&L at most once an hour, for the curve and "today". */
export async function snapshotPnl() {
  const sql = await db();
  const [{ age }] = (await sql`select extract(epoch from now() - max(t))::float as age from sig_pnl`) as { age: number | null }[];
  if (age !== null && age < 3600) return;
  const pnl = await livePnl();
  if (pnl !== null) await sql`insert into sig_pnl (pnl) values (${pnl}) on conflict do nothing`;
}

/** Saved points, and the P&L at the last snapshot before midnight Sydney time (0 before the first day). */
export async function pnlHistory(): Promise<{ pts: { t: number; v: number }[]; dayStart: number }> {
  const sql = await db();
  const [pts, base] = await Promise.all([
    sql`select extract(epoch from t)::float as t, pnl as v from sig_pnl order by t`,
    sql`select pnl from sig_pnl where t < (date_trunc('day', now() at time zone 'Australia/Sydney') at time zone 'Australia/Sydney')
        order by t desc limit 1`,
  ]);
  return { pts: pts as { t: number; v: number }[], dayStart: (base[0]?.pnl as number | undefined) ?? 0 };
}

/** The wallet(s) each position copied: the newest approvable buy ping on its outcome before our first buy (else the
 *  newest of any), and lag = seconds from that wallet's buy to our first buy. first_entry_at is our first fill's block
 *  time (it matched our trades to the second, 18 Dec 2026), and we can't buy before the ping, so a ping stamped at or
 *  after it is the wallet buying again, not what we copied: imnice's $985 buy 11 s before ours showed as "0 s" because
 *  its next fills, in our block and 13 s later, were matched instead. No ping before it: wallet only, no time. */
// ponytail: every buy ping of the held tokens, newest first; fine while the account holds dozens, not thousands
// wprice: the wallet's average price over the ping's fills; wlast: its last fill (pings since 16 Dec 2026; since 31 Dec the highest price inside one purchase), the price
// left on the book after a wallet that buys in one big order
type Copied = { wallet: string | null; lag: number | null; wprice: number | null; wlast: number | null };
async function followed(ps: Pos[]): Promise<Record<string, Copied>> {
  const out: Record<string, Copied> = {};
  if (!ps.length) return out;
  const sql = await db();
  const rows = (await sql`select token_id, wallets, trade_ts, price, last_fill, hold from sig_pings
    where side = 'BUY' and token_id = any(${ps.map((p) => p.token_id)}) order by trade_ts desc`) as { token_id: string; wallets: string | null; trade_ts: number; price: number | null; last_fill: number | null; hold: string | null }[];
  for (const p of ps) {
    const mine = rows.filter((x) => x.token_id === p.token_id);
    const entry = p.first_entry_at;
    const before = entry ? mine.filter((x) => Number(x.trade_ts) < entry) : mine;
    const r = before.find((x) => !x.hold) ?? before[0] ?? (entry ? mine.find((x) => Number(x.trade_ts) <= entry + 60) : undefined);
    out[p.token_id] = { wallet: r?.wallets ?? null, lag: r && entry && Number(r.trade_ts) < entry ? entry - Number(r.trade_ts) : null,
      wprice: r?.price == null ? null : Number(r.price), wlast: r?.last_fill == null ? null : Number(r.last_fill) };
  }
  return out;
}

/** Positions still held, biggest first, each with its P&L after entry fees. Null when Polymarket can't be read. */
export async function openBets(): Promise<(Pos & { pnl: number; url: string } & Copied)[] | null> {
  try {
    const open = (await boardPositions()).filter((p) => p.status === "OPEN" && p.current_size > 0);
    const who = await followed(open);
    return open
      .sort((a, b) => b.current_value - a.current_value)
      .map((p) => ({ ...p, pnl: netPnl(p), url: marketUrl(p), ...who[p.token_id] }));
  } catch {
    return null;
  }
}

export type ClosedBet = Copied & { token_id: string; title: string; outcome: string; url: string; closed: number | null;
  shares: number; cost: number; paid: number; pnl: number };

/** The betting history: positions sold or settled, newest first. cost includes entry fees; paid = what came back.
 *  Until 24 Dec 2026 it asked for CLOSED only, which left out every lost bet we hadn't sold: "4 won, 2 lost" was 4 and 6.
 *  Null when Polymarket can't be read. */
export async function closedBets(): Promise<ClosedBet[] | null> {
  try {
    const done = (await boardPositions()).filter((p) => p.status !== "OPEN");
    const who = await followed(done);
    return done
      .map((p) => {
        const shares = p.total_size ?? 0, cost = untouched(p) ? p.total_cost_usdc! : shares * p.avg_price, pnl = netPnl(p);
        // on the newer contract a lost bet's last event is the day we bought it: take the market's end date if that has passed
        const end = p.status === "CLOSED" || !p.end_date ? 0 : Date.parse(p.end_date) / 1000;
        const closed = end * 1000 < Date.now() ? Math.max(p.last_event_at ?? 0, end) || null : p.last_event_at;
        return { token_id: p.token_id, title: p.title, outcome: p.outcome, url: marketUrl(p), closed, ...who[p.token_id],
          shares, cost, paid: cost + pnl, pnl };
      })
      .sort((a, b) => (b.closed ?? 0) - (a.closed ?? 0));
  } catch {
    return null;
  }
}

export type OpenOrder = { id: string | null; token_id: string; side: string | null; price: number; size: number; matched: number;
  outcome: string | null; created: string | null; title: string | null; url: string | null };

/** The account's resting orders as the buying watcher last read them (it needs the key; Polymarket doesn't publish
 *  them), with each market's question. `at`: when it read them; null if no buyer has reported yet. Plus the
 *  website's own approved pings still waiting for the buyer. */
export async function openOrders(): Promise<{ at: number | null; orders: OpenOrder[]; queued: { title: string | null; outcome: string | null; since: number }[] }> {
  const raw = await getSetting("open_orders");
  const got = raw ? (JSON.parse(raw) as { at: number; orders: Omit<OpenOrder, "title" | "url">[] }) : null;
  const ids = [...new Set((got?.orders ?? []).map((o) => o.token_id))];
  const markets: Record<string, { title: string; url: string | null }> = {};
  if (ids.length) {
    try {
      const q = new URLSearchParams(ids.map((id) => ["clob_token_ids", id]));
      q.set("limit", String(2 * ids.length));
      const res = await fetch(`https://gamma-api.polymarket.com/markets?${q}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
      for (const m of res.ok ? ((await res.json()) as { question: string; slug: string; clobTokenIds: string; events?: { slug: string }[] }[]) : [])
        for (const t of JSON.parse(m.clobTokenIds ?? "[]") as string[])
          markets[t] = { title: m.question, url: m.events?.[0]?.slug ? `https://polymarket.com/event/${m.events[0].slug}/${m.slug}` : null };
    } catch {
      // no titles: rows show the outcome and price only
    }
  }
  const sql = await db();
  const queued = (await sql`select p.title, p.outcome, extract(epoch from o.created)::float as since
    from sig_orders o join sig_pings p on p.id = o.ping_id where o.status in ('queued', 'sending') order by o.created`) as
    { title: string | null; outcome: string | null; since: number }[];
  return {
    at: got?.at ?? null,
    orders: (got?.orders ?? []).map((o) => ({ ...o, title: markets[o.token_id]?.title ?? null, url: markets[o.token_id]?.url ?? null })),
    queued,
  };
}
