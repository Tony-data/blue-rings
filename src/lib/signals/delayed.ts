/** Server only: the price 1, 5 and 15 minutes after each ping, read from Polymarket and saved per ping once settled. */
import { db } from "./db";
import { DELAYS, type Delayed } from "./prices";

const HISTORY = "https://data-api.polymarket.com/v2/prices-history";
const MAX_AGE_HISTORY_S = 7 * 24 * 3600; // beyond this the points are 5 to 30 minutes apart: too coarse to tell 1 from 5
const MAX_PINGS = 150;
const BATCH = 20;
const SLACK_S = 5 * 60; // a point up to 5 minutes after the target still counts

async function history(tokenId: string, start: number, end: number, nowS: number) {
  const q = new URLSearchParams({ token_id: tokenId, start: String(start), end: String(end) });
  try {
    // a window that's over never changes: cache it for a day; one still running is fetched fresh (no cache write)
    const res = await fetch(`${HISTORY}?${q}`, {
      ...(end < nowS - 60 ? { next: { revalidate: 86_400 } } : { cache: "no-store" as const }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return [];
    // Every reply ends with one extra point (resolution_seconds 0) holding the price at the moment of asking, which is the
    // final 0 or 1 once a market has settled (pmt-research leakaudit, 22 Dec 2026): keep only the regular points.
    const data = ((await res.json()) as { data?: { timestamp: number; price: number; resolution_seconds?: number }[] }).data ?? [];
    return data.filter((x) => x.resolution_seconds !== 0);
  } catch {
    return [];
  }
}

/** Once the last point's window is over the prices can't change: save them then, and read them back after. */
const SETTLED_S = DELAYS[DELAYS.length - 1] * 60 + SLACK_S;

export async function delayedPrices(
  pings: { id: number; tokenId: string | null; side: string | null; tradeTs: number; saved: Delayed | null }[],
  nowS: number,
): Promise<Record<number, Delayed>> {
  const out: Record<number, Delayed> = {};
  for (const p of pings) if (p.saved) out[p.id] = p.saved;
  const todo = pings
    .filter((p) => !p.saved && p.side === "BUY" && p.tokenId && nowS - p.tradeTs < MAX_AGE_HISTORY_S && nowS > p.tradeTs + 60)
    .slice(0, MAX_PINGS);
  const save: [number, Delayed][] = [];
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
        if (nowS > p.tradeTs + SETTLED_S && Object.keys(d).length) save.push([p.id, d]);
      }),
    );
  }
  if (save.length) {
    try {
      const sql = await db();
      await Promise.all(save.map(([id, d]) => sql`update sig_pings set delayed = ${JSON.stringify(d)}::jsonb where id = ${id} and delayed is null`));
    } catch {
      // not saved this time: it's fetched again next load (until it's a week old)
    }
  }
  return out;
}
