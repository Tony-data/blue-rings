/** What each watched wallet holds right now, from Polymarket's Data API v2: is the wallet still in the bet we copied? */
import { getJson } from "./pmfetch";
import { listWallets } from "./wallets";

export type Held = { size: number; avg: number; value: number; pnl: number };
/** The wallets' holdings only say "still in the bet": 5 minutes old is fine, and it was most of our Polymarket traffic. */
const HELD_TTL_MS = 5 * 60_000;
type Row = { token_id: string; current_size: number; avg_price: number; current_value: number; total_pnl: number };

/** Open positions keyed `label|token_id`, plus the labels that were read (absent from a read label = sold out). */
export async function positions(labels: string[]): Promise<{ held: Record<string, Held>; read: string[] }> {
  const want = new Set(labels);
  const wallets = (await listWallets()).filter((w) => w.wallet && w.label && want.has(w.label));
  const held: Record<string, Held> = {};
  const read: string[] = [];
  await Promise.all(
    wallets.map(async (w) => {
      try {
        // ponytail: first 500 open positions only; page with next_cursor if a watched wallet ever holds more
        const q = new URLSearchParams({ user: w.wallet!, status: "OPEN", limit: "500" });
        const got = (await getJson(`https://data-api.polymarket.com/v2/positions?${q}`, HELD_TTL_MS)) as { data?: Row[] };
        for (const r of got.data ?? [])
          held[`${w.label}|${r.token_id}`] = { size: r.current_size, avg: r.avg_price, value: r.current_value, pnl: r.total_pnl };
        read.push(w.label!);
      } catch {
        // unknown: the row just doesn't say
      }
    }),
  );
  return { held, read };
}
