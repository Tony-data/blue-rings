/**
 * Current price of each outcome token, from Polymarket's public Gamma API: the live price for open markets, the
 * payout (1 or 0) for resolved ones. Used to show what a ping would have made and whether it's too late to act on.
 */
export type Live = { price: number; closed: boolean };

const GAMMA = "https://gamma-api.polymarket.com/markets";
const CHUNK = 40; // token ids are ~77 characters; this keeps each URL well under limits

type Market = { clobTokenIds?: string; outcomePrices?: string; closed?: boolean };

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
        if (Number.isFinite(p)) out[t] = { price: p, closed: !!m.closed };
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
