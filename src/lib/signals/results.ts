/**
 * The paper portfolio: every ping we'd have been allowed to approve under today's rules (a wallet's first buy per
 * outcome, over 10¢, not held: no crypto/sports, nothing ending 30+ days out, no thin or sold-out pings), as $1,000 bought at the real price 5 or 15 minutes after the ping +1¢ cost, held to the end.
 * Never at the ping price: nobody buys that fast.
 * Same method as the research holdout (D:\pmt-research\backtest\SWEEP.md), but forward-only: real pings, no hindsight.
 */
import type { Ping } from "./pings";
import { assess, notNow, type Live } from "./prices";

export const SIZE = 1000;
const COST = 0.01;
const LONGSHOT = 0.1;

export type Position = {
  p: Ping; entry: number; exit: number; pnl: number; closed: boolean; closedAt: number | null; wallet: string; band: string;
};

export function band(price: number) {
  return price <= 0.1 ? "≤10¢" : price <= 0.5 ? "10–50¢" : price <= 0.85 ? "50–85¢" : price <= 0.93 ? "85–93¢" : "93¢+";
}

/** The pings the paper portfolio takes, oldest first. */
export function paperPings(pings: Ping[]): Ping[] {
  const seen = new Set<string>();
  const out: Ping[] = [];
  for (const p of [...pings].sort((a, b) => a.tradeTs - b.tradeTs || a.id - b.id)) {
    if (p.kind !== "trade" || p.side !== "BUY" || !p.tokenId || p.price === null) continue;
    const k = `${p.wallets}|${p.tokenId}`;
    if (seen.has(k)) continue;
    seen.add(k);
    // held pings can't be approved, so they aren't taken (Dec 2026 audit: they were, though the page said not)
    if (p.price > LONGSHOT && !p.hold) out.push(p);
  }
  return out;
}

/** `entryPx`: the price we'd really have bought at; a ping without one (too new, or no price saved) isn't counted. */
export function positions(pings: Ping[], live: Record<string, Live>, entryPx: (p: Ping) => number | undefined): Position[] {
  return pings.flatMap((p) => {
    const l = live[p.tokenId!], px = entryPx(p);
    if (!l || px === undefined || px + COST >= 0.99) return [];
    const entry = px + COST;
    const pnl = SIZE * (l.price / entry - 1 - l.fee * (1 - entry)); // taker fee on the buy, as in prices.copyPnl
    return [{ p, entry, exit: l.price, pnl, closed: l.closed, closedAt: l.closedAt,
      wallet: p.wallets ?? "?", band: band(p.price!) }];
  });
}

/**
 * Realized P&L over time (each bet counted when its market closes), then a last point with open bets at today's price.
 * Drawdown is the deepest fall from a high on that line; peak capital is the most money tied up at once.
 */
export function curve(pos: Position[], nowS: number) {
  const closed = pos.filter((x) => x.closed).sort((a, b) => (a.closedAt ?? a.p.tradeTs) - (b.closedAt ?? b.p.tradeTs));
  const pts: { t: number; v: number }[] = [{ t: Math.min(...pos.map((x) => x.p.tradeTs), nowS), v: 0 }];
  let v = 0;
  for (const x of closed) pts.push({ t: Math.max(x.closedAt ?? x.p.tradeTs, x.p.tradeTs), v: (v += x.pnl) });
  const open = pos.filter((x) => !x.closed);
  pts.push({ t: nowS, v: v + open.reduce((s, x) => s + x.pnl, 0) });
  let high = 0, dd = 0, ddAt = pts[0].t;
  for (const pt of pts) {
    high = Math.max(high, pt.v);
    if (pt.v - high < dd) [dd, ddAt] = [pt.v - high, pt.t];
  }
  const ev = pos.flatMap((x) => [[x.p.tradeTs, 1], [x.closed ? (x.closedAt ?? nowS) : nowS + 1, -1]] as [number, number][]);
  let live = 0, peak = 0;
  for (const [, d] of ev.sort((a, b) => a[0] - b[0] || a[1] - b[1])) peak = Math.max(peak, (live += d));
  return { pts, drawdown: dd, drawdownAt: ddAt, peakCapital: peak * SIZE, openCapital: open.length * SIZE };
}

export type Group = { key: string; n: number; resolved: number; wins: number; pnl: number; open: number };

export function groupBy(pos: Position[], key: (x: Position) => string): Group[] {
  const m = new Map<string, Group>();
  for (const x of pos) {
    const g = m.get(key(x)) ?? { key: key(x), n: 0, resolved: 0, wins: 0, pnl: 0, open: 0 };
    g.n++;
    g.pnl += x.pnl;
    if (x.closed) {
      g.resolved++;
      if (x.pnl > 0) g.wins++;
    } else g.open++;
    m.set(g.key, g);
  }
  return [...m.values()].sort((a, b) => b.pnl - a.pnl);
}

export function quantile(xs: number[], q: number) {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : null;
}

// a self-check of the paper rules, the drawdown maths and what Approve refuses: run with `npx tsx src/lib/signals/results.ts`
if (typeof process !== "undefined" && process.argv[1]?.endsWith("results.ts")) {
  const mk = (id: number, w: string, tok: string, price: number, ts: number, hold: string | null = null) =>
    ({ id, kind: "trade", side: "BUY", wallets: w, tokenId: tok, price, tradeTs: ts, hold }) as Ping;
  const taken = paperPings([mk(1, "a", "x", 0.3, 1), mk(2, "a", "x", 0.4, 2), mk(3, "b", "x", 0.3, 3), mk(4, "a", "y", 0.05, 4)]);
  console.assert(taken.map((p) => p.id).join() === "1,3", "first per wallet+outcome, no longshots");
  const held = paperPings([mk(5, "c", "z", 0.3, 5, "Crypto"), mk(6, "c", "z", 0.3, 6)]);
  console.assert(held.length === 0, "a held first ping isn't taken, and a later add isn't a first buy");
  const L = (price: number, closed: boolean, closedAt: number | null): Live => ({ price, closed, closedAt, end: null, liquidity: null, fee: 0, slug: null });
  const pos = positions([mk(1, "a", "x", 0.4, 1), mk(2, "a", "y", 0.4, 2), mk(3, "a", "z", 0.4, 3)],
    { x: L(1, true, 10), y: L(0, true, 20), z: L(1, false, null) }, (p) => (p.id === 3 ? undefined : 0.49));
  console.assert(pos.length === 2, "a ping without an entry price is not counted");
  const c = curve(pos, 30);
  console.assert(c.pts.map((p) => p.v).join() === "0,1000,0,0" && c.drawdown === -1000 && c.peakCapital === 2000, JSON.stringify(c));
  // Approve (prices.ts · notNow): a market past its listed end date is refused only once it has really closed
  const T = 1797815820, DAY = 86400; // imnice's No on "Will Spider-Man die in Avengers: Doomsday?", 77¢, two days past the listed end, in review
  const no = (l: Partial<Live>, after = 60) => {
    const p = { ...mk(1, "a", "x", 0.77, T), grade: "good" }, live = { ...L(0.77, false, null), end: T - 2 * DAY, review: true, ...l };
    return notNow({ ...p, ...assess(p, live, T + after), nowS: T + after, nthWallet: 1, live });
  };
  const is = (got: string | null, want: string | null) => console.assert(got === want, `got "${got}", want "${want}"`);
  is(no({}), null);
  is(no({ closed: true }), "Market has closed");
  is(no({ end: T + 40 * DAY }), "Ends 40 days after the ping");
  is(no({ price: 0.8, end: null }), null);
  is(no({ price: 0.01 }, 360), "1¢ or less: as good as lost"); // the ruling went the other way before the tap
  is(no({ price: 0.01 }, 10), null); // seconds after the trade this price can still be the one from before it
  console.log("results self-check done");
}
