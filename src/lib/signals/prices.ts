/**
 * Current price of each outcome token, from Polymarket's public Gamma API: the live price for open markets, the
 * payout (1 or 0) for resolved ones. Used to show what a ping would have made and whether it's too late to act on.
 */
/** end: when the market is due to end; closedAt: when it closed; times in seconds. liquidity in $. */
export type Live = { price: number; closed: boolean; end: number | null; closedAt: number | null; liquidity: number | null };

const GAMMA = "https://gamma-api.polymarket.com/markets";
const CHUNK = 40; // token ids are ~77 characters; this keeps each URL well under limits

type Market = {
  clobTokenIds?: string; outcomePrices?: string; closed?: boolean;
  endDate?: string; closedTime?: string; liquidityNum?: number;
};

const secs = (s?: string) => {
  const t = s ? Date.parse(s.replace(" ", "T").replace(/\+00$/, "Z")) : NaN;
  return Number.isFinite(t) ? t / 1000 : null;
};

async function fetchChunk(ids: string[], closed: boolean): Promise<Market[]> {
  const q = new URLSearchParams(ids.map((id) => ["clob_token_ids", id]));
  if (closed) q.set("closed", "true"); // Gamma leaves resolved markets out unless asked
  try {
    const res = await fetch(`${GAMMA}?${q}`, { next: { revalidate: 30 }, signal: AbortSignal.timeout(8_000) });
    return res.ok ? ((await res.json()) as Market[]) : [];
  } catch {
    return []; // no price: the row just shows without the P&L line
  }
}

/** Prices by token id, plus `asOf`: when they were read (seconds), so "too late" is judged at that moment. */
export async function livePrices(tokenIds: string[]): Promise<{ prices: Record<string, Live>; asOf: number }> {
  const ids = [...new Set(tokenIds)];
  const chunks = Array.from({ length: Math.ceil(ids.length / CHUNK) }, (_, i) => ids.slice(i * CHUNK, (i + 1) * CHUNK));
  const markets = (await Promise.all(chunks.flatMap((c) => [fetchChunk(c, false), fetchChunk(c, true)]))).flat();
  const out: Record<string, Live> = {};
  for (const m of markets) {
    try {
      const tokens = JSON.parse(m.clobTokenIds ?? "[]") as string[];
      const prices = JSON.parse(m.outcomePrices ?? "[]") as string[];
      tokens.forEach((t, i) => {
        const p = Number(prices[i]);
        if (Number.isFinite(p))
          out[t] = { price: p, closed: !!m.closed, end: secs(m.endDate), closedAt: secs(m.closedTime),
            liquidity: Number.isFinite(m.liquidityNum) ? m.liquidityNum! : null };
      });
    } catch {
      // malformed market: skip it
    }
  }
  return { prices: out, asOf: Date.now() / 1000 };
}

/** Is a ping still worth acting on, and if not, why. Also what $1,000 bought at the ping (+1¢ cost) is worth now. */
export const COPY_USD = 1000;
const COST = 0.01;
const TOO_FAR = 0.05; // the same 5¢ the watcher's order-book check allows
const MAX_AGE_S = 24 * 3600; // the helper ignores approvals older than a day

export function assess(
  p: { side: string | null; price: number | null; tradeTs: number; grade: string | null },
  live: Live | undefined,
  nowS: number,
): { late: string | null; pnl: number | null; entry: number | null } {
  const buy = p.side === "BUY" && p.price !== null;
  const entry = buy ? Math.min(p.price! + COST, 0.99) : null;
  const pnl = entry !== null && live ? COPY_USD * (live.price / entry - 1) : null;
  let late: string | null = null;
  if (!buy) late = p.side === "SELL" ? "A sell: nothing to copy" : null;
  else if (live?.closed) late = "Market has closed";
  else if (nowS - p.tradeTs > MAX_AGE_S) late = "Over a day old";
  else if (live && live.price - p.price! >= TOO_FAR)
    late = `Too late: up ${Math.round((live.price - p.price!) * 100)}¢ since the ping`;
  return { late, pnl, entry };
}

/**
 * The outcome's price 1, 5 and 15 minutes after each ping, from Data API v2 price history (1-minute points for about
 * the last 7 days, coarser before that), so the board can show what buying a little late would have made.
 */
export const DELAYS = [1, 5, 15] as const;
export type Delayed = Partial<Record<(typeof DELAYS)[number], number>>;

const HISTORY = "https://data-api.polymarket.com/v2/prices-history";
const MAX_AGE_HISTORY_S = 7 * 24 * 3600; // beyond this the points are 5 to 30 minutes apart: too coarse to tell 1 from 5
const MAX_PINGS = 150;
const BATCH = 20;
const SLACK_S = 5 * 60; // a point up to 5 minutes after the target still counts

async function history(tokenId: string, start: number, end: number, nowS: number) {
  const q = new URLSearchParams({ token_id: tokenId, start: String(start), end: String(end) });
  try {
    // a window that's over never changes: keep it for a day; one still running, only briefly
    const res = await fetch(`${HISTORY}?${q}`, {
      next: { revalidate: end < nowS - 60 ? 86_400 : 30 },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    return ((await res.json()) as { data?: { timestamp: number; price: number }[] }).data ?? [];
  } catch {
    return [];
  }
}

export async function delayedPrices(
  pings: { id: number; tokenId: string | null; side: string | null; tradeTs: number }[],
  nowS: number,
): Promise<Record<number, Delayed>> {
  const todo = pings
    .filter((p) => p.side === "BUY" && p.tokenId && nowS - p.tradeTs < MAX_AGE_HISTORY_S && nowS > p.tradeTs + 60)
    .slice(0, MAX_PINGS);
  const out: Record<number, Delayed> = {};
  for (let i = 0; i < todo.length; i += BATCH) {
    await Promise.all(
      todo.slice(i, i + BATCH).map(async (p) => {
        const end = p.tradeTs + DELAYS[DELAYS.length - 1] * 60 + SLACK_S;
        const pts = (await history(p.tokenId!, p.tradeTs, end, nowS)).sort((a, b) => a.timestamp - b.timestamp);
        const d: Delayed = {};
        for (const m of DELAYS) {
          const t = p.tradeTs + m * 60;
          const hit = pts.find((x) => x.timestamp >= t && x.timestamp <= t + SLACK_S);
          if (hit) d[m] = hit.price;
        }
        out[p.id] = d;
      }),
    );
  }
  return out;
}

/** What $1,000 bought at `price` (+1¢ cost) is worth at `now`. */
export function copyPnl(price: number, now: number) {
  return COPY_USD * (now / Math.min(price + COST, 0.99) - 1);
}
