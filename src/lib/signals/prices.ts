/**
 * Current price of each outcome token, from Polymarket's public Gamma API: the live price for open markets, the
 * payout (1 or 0) for resolved ones. Used to show what a ping would have made and whether it's too late to act on.
 */
import type { Held } from "./positions";
/**
 * end: when the market is due to end; closedAt: when it closed; times in seconds. liquidity in $. fee: the taker fee
 * rate a buyer pays (0 when the market has fees off), from Gamma's feeSchedule (docs.polymarket.com/trading/fees).
 */
export type Live = {
  price: number; closed: boolean; end: number | null; closedAt: number | null; liquidity: number | null; fee: number;
  slug: string | null; // the market's own slug: /event/<event>/<slug> opens that market's order panel
  skip?: boolean; // a crypto or sports market
  review?: boolean; // a result is proposed or disputed but not settled ("In review" on Polymarket): it still trades
};

const GAMMA = "https://gamma-api.polymarket.com/markets";
const CHUNK = 40; // token ids are ~77 characters; this keeps each URL well under limits

type Market = {
  clobTokenIds?: string; outcomePrices?: string; closed?: boolean; slug?: string;
  endDate?: string; closedTime?: string; liquidityNum?: number; umaResolutionStatus?: string | null;
  feesEnabled?: boolean; feeSchedule?: { rate?: number } | null; // not makerBaseFee/takerBaseFee: deprecated, never the rate
  tags?: { slug?: string }[]; sportsMarketType?: string | null; // every game has one; not gameStartTime, which oil price markets carry too
};
/** Never bought: the watcher (alerts/rules.py skip_tags) holds these, but lets a ping through when it can't read the
 *  category (3 of 198 sports and crypto pings, 14-22 Dec 2026). Here it comes with the price, and no price means no buy. */
const SKIP_TAGS = ["crypto", "sports", "esports"];

const secs = (s?: string) => {
  const t = s ? Date.parse(s.replace(" ", "T").replace(/\+00$/, "Z")) : NaN;
  return Number.isFinite(t) ? t / 1000 : null;
};

async function fetchChunk(ids: string[], closed: boolean): Promise<Market[]> {
  const q = new URLSearchParams(ids.map((id) => ["clob_token_ids", id]));
  q.set("limit", String(2 * CHUNK)); // Gamma returns 20 markets unless told otherwise: half of every 40 went missing
  q.set("include_tag", "true"); // the category, for notNow()
  if (closed) q.set("closed", "true"); // Gamma leaves resolved markets out unless asked
  for (const ms of [4_000, 8_000]) { // one retry: a single failed read used to cost the whole auto-buy
    try {
      const res = await fetch(`${GAMMA}?${q}`, { cache: "no-store", signal: AbortSignal.timeout(ms) } /* live prices: fresh each time, no cache write */);
      if (res.ok) return (await res.json()) as Market[];
    } catch {} // timed out or unreachable
  }
  return []; // no price: the row just shows without the P&L line
}

/** Prices by token id, plus `asOf`: when they were read (seconds), so "too late" is judged at that moment. */
export async function livePrices(tokenIds: string[]): Promise<{ prices: Record<string, Live>; asOf: number }> {
  const ids = [...new Set(tokenIds)];
  const split = (xs: string[]) => Array.from({ length: Math.ceil(xs.length / CHUNK) }, (_, i) => xs.slice(i * CHUNK, (i + 1) * CHUNK));
  const out: Record<string, Live> = {};
  // open markets first; ask for closed ones only for the tokens still missing (was both for every chunk: 2x the calls)
  read((await Promise.all(split(ids).map((c) => fetchChunk(c, false)))).flat(), out);
  const missing = ids.filter((t) => !(t in out));
  if (missing.length) read((await Promise.all(split(missing).map((c) => fetchChunk(c, true)))).flat(), out);
  return { prices: out, asOf: Date.now() / 1000 };
}

function read(markets: Awaited<ReturnType<typeof fetchChunk>>, out: Record<string, Live>) {
  for (const m of markets) {
    try {
      const tokens = JSON.parse(m.clobTokenIds ?? "[]") as string[];
      const prices = JSON.parse(m.outcomePrices ?? "[]") as string[];
      tokens.forEach((t, i) => {
        const p = Number(prices[i]);
        if (Number.isFinite(p))
          out[t] = { price: p, closed: !!m.closed, end: secs(m.endDate), closedAt: secs(m.closedTime),
            liquidity: Number.isFinite(m.liquidityNum) ? m.liquidityNum! : null,
            fee: m.feesEnabled ? Number(m.feeSchedule?.rate ?? 0.05) || 0 : 0, // fees on, no schedule: assume the higher rate
            slug: m.slug ?? null, review: !m.closed && ["proposed", "disputed"].includes(m.umaResolutionStatus ?? ""),
            skip: !!(m.sportsMarketType || m.tags?.some((t) => SKIP_TAGS.includes(t.slug ?? ""))) };
      });
    } catch {
      // malformed market: skip it
    }
  }
}

/** The hand-checked wallets. Any other wallet is a trial wallet, chosen by the backtest's rules alone. Both are bought alike
 *  (autobuy.ts onNewPing); only the Wallets page keeps them apart. */
export const VERIFIED = ["imnice", "mrworldwide", "aenews2", "seal7", "dromedaryy", "car", "eightpenguins"];
export const isVerified = (wallets: string | null) =>
  (wallets ?? "").toLowerCase().split(",").some((w) => VERIFIED.includes(w.trim()));

/** Wallets whose pings still come and can be approved, but are never bought without a tap. Matched on the ping's wallet label, any
 *  case. Car and eightpenguins (Ando, 18 Dec 2026): under the live rule they lost −3.3% over 758 bets Jan–Dec 2026 at $75, negative
 *  in both halves (pmt-research/car-eight/RESULT.md). The Spirit of Ukraine>UMA (Ando asked to follow it, 24 Dec 2026): its 59
 *  settled first buys we could have copied since Nov 2024 lost 14.3% per $1; it earns by taking 95¢+ bets with $1.8M (pmt-research/spirit). */
export const NO_AUTO_BUY = ["car", "eightpenguins", "the spirit of ukraine>uma"];
export const needsTap = (wallet: string | null) => NO_AUTO_BUY.includes((wallet ?? "").trim().toLowerCase());

/** A find of our own (a rule that pays something people don't expect, a model's price), not a wallet's trade: a research script on
 *  Ando's PC hands it to the watcher (alerts/own.py) and it arrives as "Rule: <name>". Never bought without a tap. The checks that
 *  only make sense for copying a wallet don't apply to it: no crypto or sports, nothing at 10¢ or less. */
export const isOwn = (wallets: string | null) => !!wallets?.startsWith("Rule: ");

/** The most one bet costs, whichever wallet and price. The buyer holds the same maximum (alerts/autobuy.py MAX_STAKE): to
 *  raise it, change both. */
export const TOP_STAKE = 75;

/**
 * Dollars per bet, by what the account is worth (account.ts accountValue): a 6th of what it has over $300, in $5 steps, never
 * under $5 or over TOP_STAKE. $75 from $735 up, $50 at $600, $15 at $400. Ando, 28 Dec 2026 (was a 17th, $35 at most). It swings
 * more: in simulated years from $794 the average ends higher ($1,535 against $1,249), the typical one lower ($887 against $1,054),
 * and it falls under $300 in 39% of them against 3%, at about a buy a day (pmt-research/stake75/s75b.py). null, not read for a
 * day: $20. Stored on the order as sig_orders.stake, which the buyer spends.
 */
export function stakeFor(account: number | null) {
  return account === null ? 20 : Math.min(TOP_STAKE, Math.max(5, Math.round((account - 300) / 6 / 5) * 5));
}

/**
 * The link the website's Approve opens: that market's own page with the outcome and amount in the #bluerings fragment,
 * which the Blue Rings Chrome extension (extension/ in Polymarket-Tools) reads to select the outcome and type the
 * amount; you click Buy. Without the market's slug the event page can't say which market, so no pre-fill.
 */
export function orderUrl(url: string, outcome: string | null, live: Live | undefined, stake: number) {
  if (!live?.slug || !outcome || !/^https:\/\/polymarket\.com\/event\/[^/?#]+$/.test(url)) return url;
  return `${url}/${live.slug}#bluerings=${encodeURIComponent(outcome)}:${stake}`;
}

/** Is a ping still worth acting on, and if not, why. Also what $1,000 bought at the ping (+1¢ cost) is worth now. */
export const COPY_USD = 1000;
export const COST = 0.01;
const TOO_FAR = 0.05; // the same 5¢ the watcher's order-book check allows

/** Why a buy failed, in words. Polymarket only says "no orders found to match with FAK order"; the seller's price next
 *  to our limit says what happened. The same sum as the buyer's limit() (autobuy.py): 5¢ over the last price the wallet paid, which
 *  counts at most 10¢ over the ping, or 10¢ over the ping for mrworldwide, the extra within 90¢; 3¢ over the ping when the wallet waited
 *  with a bid. `ask` is read just after the order is sent, so it can differ slightly from what the order met. */
export function whyFailed(error: string | null, price: number | null, ask: number | null, waited?: boolean | null, wallets?: string | null, last?: number | null) {
  if (!error) return "No reason was recorded.";
  if (price === null || ask === null || !/\b(FAK|FOK)\b/.test(error)) return error;
  const cents = (p: number) => Math.min(Math.floor(Number((p * 100).toFixed(3))), 99);
  const from = waited === false ? Math.max(price, Math.min(last ?? 0, price + 0.1)) : price;
  const more = Math.max(from + TOO_FAR, wallets === "mrworldwide" ? price + 0.1 : 0);
  const limit = waited ? cents(price + 0.03) : Math.max(cents(price + TOO_FAR), Math.min(cents(more), 90));
  const seller = `the cheapest seller wanted ${(ask * 100).toFixed(1)}¢`;
  return ask * 100 > limit + 1e-6
    ? `Too expensive: ${seller}, over our ${limit}¢ limit.`
    : `Not enough for sale: ${seller}, but there wasn't enough under our ${limit}¢ limit when the order arrived.`;
}

const MAX_AGE_S = 15 * 60; // real pings bought 15 min after the trade lose money on Results: past that, nothing to act on

export function assess(
  p: { side: string | null; price: number | null; tradeTs: number; grade: string | null },
  live: Live | undefined,
  nowS: number,
): { late: string | null; pnl: number | null; entry: number | null } {
  const buy = p.side === "BUY" && p.price !== null;
  const entry = buy ? Math.min(p.price! + COST, 0.99) : null;
  const pnl = entry !== null && live ? copyPnl(p.price!, live.price, live.fee) : null;
  let late: string | null = null;
  if (!buy) late = p.side === "SELL" ? "A sell: nothing to copy" : null;
  else if (live?.closed) late = "Market has closed";
  else if (nowS - p.tradeTs > MAX_AGE_S) late = "Over 15 minutes old: past the window where pings have made money";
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

/**
 * What $1,000 bought at `price` (+1¢ cost) is worth at `now`, after Polymarket's taker fee on the buy: shares x rate x
 * p x (1 - p), which for $1,000 is $1,000 x rate x (1 - p). Holding to the end and redeeming pays no fee.
 */
const LONGSHOT = 0.1, MAX_END_DAYS = 30, NO_ROOM = 0.99;

/**
 * Why a buy ping can't be approved right now, checked each time the page loads, or null if it passes everything:
 * today's rules (also for pings sent before a rule existed) plus whether it's still worth buying. Waiting shows only
 * pings that pass; the rest go to Missed with this reason, and Telegram Approve refuses them (pings.ts · whyNotNow). Crypto/sports comes from the watcher's stored hold.
 */
/**
 * Polymarket's positions list lags a new buy (and the site caches it for a minute): right after a ping the wallet's
 * fresh position is often missing, which read as "sold out" and refused 2 good Telegram approvals on 15 Dec 2026.
 * A missing position only counts as sold once the trade is this old.
 */
export const POSITIONS_LAG_S = 30 * 60;

/**
 * Past the end date Polymarket lists, but still trading: usually the day of the event itself, or a result being decided. It
 * isn't over until `closed`: of 445 buy pings on 14-23 Dec 2026, 63 came after the listed end and none of those markets had
 * closed. Until 23 Dec Approve and auto-buy refused them all as "Past its end date" (Ando). Copies of them did as well as any
 * other (pmt-research reviewpings/): good outside wallets' made +3.5% and +7.2% per $1, the rest of theirs +3.7% and +4.4%.
 */
export const pastEnd = (l: Live | undefined, nowS: number) => !!l && !l.closed && !!l.end && l.end < nowS;

export function notNow(p: {
  late: string | null; kind: string; side: string | null; price: number | null; tradeTs: number; nowS: number;
  nthWallet: number; wallets: string | null; live?: Live; holds?: Held | null;
}): string | null {
  if (p.late || p.kind !== "trade" || p.side !== "BUY" || p.price === null) return p.late;
  if (p.nthWallet > 1) return "Repeat add: only the first buy is approvable";
  if (p.price <= LONGSHOT && !isOwn(p.wallets)) return "10¢ or less";
  const l = p.live;
  if (!l) return "No current price from Polymarket: can't check it";
  if (l.skip && !isOwn(p.wallets)) return "Crypto or sports market";
  if (l.end && l.end - p.tradeTs > MAX_END_DAYS * 86400) return `Ends ${Math.round((l.end - p.tradeTs) / 86400)} days after the ping`;
  if (l.price >= NO_ROOM) return "99¢ or more: nothing left to win";
  // the result came in against it since the ping. Not in the first 5 minutes: this price can still be from before the trade
  if (l.price <= 1 - NO_ROOM && p.nowS - p.tradeTs > 300) return "1¢ or less: as good as lost";
  // ponytail: a buy-then-sell inside 30 min still passes; check the wallet's SELL pings if that ever matters
  const missing = p.holds === null && p.nowS - p.tradeTs > POSITIONS_LAG_S;
  if (missing || (p.holds && p.holds.value < 1)) return `${p.wallets} has sold out`; // an emptied position lingers at $0
  return null;
}

export function copyPnl(price: number, now: number, fee = 0) {
  const entry = Math.min(price + COST, 0.99);
  return COPY_USD * (now / entry - 1 - fee * (1 - entry));
}
