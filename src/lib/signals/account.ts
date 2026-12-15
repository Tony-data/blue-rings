/** Server only: the shared trading account's real P&L from Polymarket, live, plus hourly snapshots for the curve. */
import { db } from "./db";

export const ACCOUNT = "0x1bbb8ac23b6a3c668a680ff0de8f4ad80157f958"; // the trading account (a public address)
const API = "https://data-api.polymarket.com/v2";

async function get(path: string) {
  // fresh every time: no Vercel cache writes (the board refreshes every 10 s)
  const res = await fetch(`${API}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

type Pos = { total_pnl: number };
type Point = { fees_paid?: number };

/** Profit so far: each position's P&L at today's prices (open and closed) less the fees Polymarket charged.
 *  Null when Polymarket can't be read. */
export async function livePnl(): Promise<number | null> {
  return (await livePoint())?.v ?? null;
}

/** The live P&L with the time it was read. */
export async function livePoint(): Promise<{ t: number; v: number } | null> {
  try {
    // ponytail: first 500 positions of each kind; page with next_cursor if the account ever holds more
    const [open, closed, hist] = await Promise.all([
      get(`positions?user=${ACCOUNT}&status=OPEN&limit=500`),
      get(`positions?user=${ACCOUNT}&status=CLOSED&limit=500`),
      get(`user-pnl?user=${ACCOUNT}&interval=all&fidelity=1h`),
    ]);
    const pos = [...(open.data ?? []), ...(closed.data ?? [])] as Pos[];
    const fees = ((hist.data?.points ?? []) as Point[]).at(-1)?.fees_paid ?? 0; // negative; updated with each trade
    return { t: Date.now() / 1000, v: pos.reduce((s, p) => s + (p.total_pnl ?? 0), 0) + fees };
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
