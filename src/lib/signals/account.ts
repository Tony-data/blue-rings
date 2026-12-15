/** Server only: the shared trading account's real P&L from Polymarket, live, plus hourly snapshots for the curve. */
import { cache } from "react";
import { db } from "./db";

export const ACCOUNT = "0x1bbb8ac23b6a3c668a680ff0de8f4ad80157f958"; // the trading account (a public address)
const API = "https://data-api.polymarket.com/v2";

async function get(path: string) {
  // fresh every time: no Vercel cache writes (the board refreshes every 10 s)
  const res = await fetch(`${API}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

export type Pos = {
  token_id: string; title: string; outcome: string; current_price: number; current_size: number;
  current_value: number; total_pnl: number; entry_fees_usdc: number | null;
};
export type Trade = { side: string; token_id: string; price: number; size: number; timestamp: number; title: string; outcome: string };

/** Every position the account has held (open and closed). */
export const accountPositions = cache(async (): Promise<Pos[]> => {
  // ponytail: first 500 of each kind; page with next_cursor if the account ever holds more
  const [open, closed] = await Promise.all([
    get(`positions?user=${ACCOUNT}&status=OPEN&limit=500`),
    get(`positions?user=${ACCOUNT}&status=CLOSED&limit=500`),
  ]);
  return [...(open.data ?? []), ...(closed.data ?? [])];
});

/** The account's own fills, newest first (maker and taker). */
export const accountTrades = cache(async (): Promise<Trade[]> => {
  // ponytail: last 500 fills; page with next_cursor once a day ever has more
  return (await get(`trades?user=${ACCOUNT}&taker_only=false&limit=500`)).data ?? [];
});

export type Bought = { usd: number; pnl: number | null };

/** What the account really bought of each ping's outcome at or after the ping (by hand or auto-buy), with its P&L
 *  after entry fees. Pings with no such buy are left out; null when Polymarket can't be read. */
export async function boughtFor(pings: { id: number; tokenId: string | null; tradeTs: number }[]): Promise<Record<number, Bought> | null> {
  try {
    const [trades, positions] = await Promise.all([accountTrades(), accountPositions()]);
    const out: Record<number, Bought> = {};
    for (const p of pings) {
      const buys = trades.filter((t) => t.side === "BUY" && t.token_id === p.tokenId && t.timestamp >= p.tradeTs);
      if (!buys.length) continue;
      const usd = buys.reduce((s, t) => s + t.size * t.price, 0), shares = buys.reduce((s, t) => s + t.size, 0);
      const pos = positions.find((x) => x.token_id === p.tokenId);
      const fee = pos?.entry_fees_usdc && pos.current_size ? (pos.entry_fees_usdc * shares) / pos.current_size : 0;
      out[p.id] = { usd, pnl: pos ? shares * pos.current_price - usd - fee : null };
    }
    return out;
  } catch {
    return null;
  }
}

/** A position's P&L after the fees paid to enter it (Polymarket's total_pnl leaves them out). */
export const netPnl = (p: Pos) => (p.total_pnl ?? 0) - (p.entry_fees_usdc ?? 0);

/** Profit so far: every position at today's prices, less entry fees. Null when Polymarket can't be read. */
export async function livePnl(): Promise<number | null> {
  return (await livePoint())?.v ?? null;
}

/** The live P&L with the time it was read. */
export async function livePoint(): Promise<{ t: number; v: number } | null> {
  try {
    // ponytail: exit fees on positions sold early aren't in entry_fees_usdc; add them if we start selling
    return { t: Date.now() / 1000, v: (await accountPositions()).reduce((s, p) => s + netPnl(p), 0) };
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
