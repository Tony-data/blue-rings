/** Pings (wallet trades and fast moves) and each person's own decision on them. */
import { accountValue } from "./account";
import { ring } from "./bell";
import { db } from "./db";
import { positions } from "./positions";
import { assess, livePrices, notNow, stakeFor, type Delayed, type Live } from "./prices";

export type Reason = [sign: "+" | "-" | "", text: string];
export type Status = "approved" | "skipped";

export type Ping = {
  id: number;
  tradeTs: number;
  received: number; // when the website got it (seconds)
  kind: "trade" | "cluster" | "move";
  headline: string;
  body: string;
  url: string;
  wallets: string | null;
  side: string | null;
  outcome: string | null;
  title: string | null;
  price: number | null;
  usd: number | null;
  grade: string | null;
  reasons: Reason[];
  priceNow: number | null;
  moveFrom: number | null;
  moveSecs: number | null;
  nTrades: number | null;
  nWallets: number | null;
  fillOk: boolean | null;
  fillText: string | null;
  tokenId: string | null;
  conditionId: string | null;
  hold: string | null; // why it can't be approved; null = approvable
  autoNote: string | null; // what auto-buy decided on arrival (ingest), e.g. "🤖 Auto-buying $35"
  saved: Delayed | null; // prices 1/5/15 min after the ping, once saved
  status: Status | null; // this person's decision
  decidedVia: string | null;
  done: boolean; // this person's helper has run it
};

type Row = Record<string, unknown>;

export function toPing(r: Row): Ping {
  return {
    id: r.id as number,
    tradeTs: Number(r.trade_ts),
    received: r.received ? new Date(r.received as string).getTime() / 1000 : 0,
    kind: r.kind as Ping["kind"],
    headline: r.headline as string,
    body: r.body as string,
    url: r.url as string,
    wallets: r.wallets as string | null,
    side: r.side as string | null,
    outcome: r.outcome as string | null,
    title: r.title as string | null,
    price: r.price as number | null,
    usd: r.usd as number | null,
    grade: r.grade as string | null,
    reasons: (r.reasons as Reason[]) ?? [],
    priceNow: r.price_now as number | null,
    moveFrom: r.move_from as number | null,
    moveSecs: r.move_secs as number | null,
    nTrades: r.n_trades as number | null,
    nWallets: r.n_wallets as number | null,
    fillOk: r.fill_ok as boolean | null,
    fillText: r.fill_text as string | null,
    tokenId: r.token_id as string | null,
    conditionId: (r.condition_id as string | null) ?? null,
    hold: (r.hold as string | null) ?? null,
    autoNote: (r.auto_note as string | null) ?? null,
    saved: (r.delayed as Delayed | null) ?? null,
    status: (r.status as Status | null) ?? null,
    decidedVia: (r.via as string | null) ?? null,
    done: !!r.done,
  };
}

/** The latest pings with this person's decisions. */
export async function pingsFor(userId: number, limit = 300, lean = false): Promise<Ping[]> {
  const sql = await db();
  // lean: everything but the long text (body, reasons, fill text), for pages that only count and price pings (Results)
  const rows = (await (lean
    ? sql`
    select p.id, p.trade_ts, p.received, p.kind, p.headline, p.url, p.wallets, p.side, p.outcome, p.title, p.price, p.usd,
      p.grade, p.price_now, p.move_from, p.move_secs, p.n_trades, p.n_wallets, p.fill_ok, p.token_id, p.condition_id,
      p.hold, p.delayed, d.status, d.via, d.done from sig_pings p
    left join sig_decisions d on d.ping_id = p.id and d.user_id = ${userId}
    order by p.trade_ts desc, p.id desc limit ${limit}`
    : sql`
    select p.*, d.status, d.via, d.done from sig_pings p
    left join sig_decisions d on d.ping_id = p.id and d.user_id = ${userId}
    order by p.trade_ts desc, p.id desc limit ${limit}`)) as Row[];
  return rows.map(toPing);
}

export async function pingById(id: number): Promise<Ping | null> {
  const sql = await db();
  const rows = (await sql`select * from sig_pings where id = ${id}`) as Row[];
  return rows[0] ? toPing(rows[0]) : null;
}

/** Records this person's decision. First decision wins; returns false if they had already decided. */
export async function decide(pingId: number, userId: number, status: Status, via: string): Promise<boolean> {
  const sql = await db();
  const rows = await sql`
    insert into sig_decisions (ping_id, user_id, status, via)
    select ${pingId}, ${userId}, ${status}, ${via} where exists (select 1 from sig_pings where id = ${pingId})
    on conflict (ping_id, user_id) do nothing
    returning ping_id`;
  if (rows.length === 1 && status === "approved" && via === "telegram") {
    // Telegram Approve = auto-buy: one buy per ping, whoever approves first; only approvable pings (buys, not held)
    // only an owner's approval spends the shared account's money (security review, Dec 2026)
    await sql`insert into sig_orders (ping_id, status, stake)
              select id, 'queued', ${stakeFor(await accountValue())} from sig_pings
              where id = ${pingId} and kind = 'trade' and side = 'BUY' and hold is null
                and exists (select 1 from sig_users where id = ${userId} and is_admin)
              on conflict do nothing`;
    ring(); // the buying computer, and this person's helper
  }
  if (rows.length === 1 && status === "approved" && via === "website") {
    // website Approve opens the pre-filled order in that browser: the helper mustn't open it again
    await sql`update sig_decisions set done = now() where ping_id = ${pingId} and user_id = ${userId}`;
  }
  return rows.length === 1;
}

/** Approvals this person's helper hasn't acted on yet, oldest first. */
export async function pendingApprovals(userId: number) {
  const sql = await db();
  const rows = (await sql`
    select p.*, d.status, d.via, d.decided from sig_decisions d join sig_pings p on p.id = d.ping_id
    where d.user_id = ${userId} and d.status = 'approved' and d.done is null
      and d.decided > now() - interval '1 day'
    order by d.decided asc limit 50`) as Row[];
  return rows.map((r) => ({ ...toPing(r), decided: r.decided as string }));
}

export async function markDone(userId: number, pingId: number): Promise<boolean> {
  const sql = await db();
  const rows = await sql`
    update sig_decisions set done = now()
    where user_id = ${userId} and ping_id = ${pingId} and status = 'approved' and done is null returning ping_id`;
  return rows.length === 1;
}

/** Telegram Approve runs the same checks as the Waiting tab, at the moment of the tap: `why` not to buy, or null. `live`: the
 * market as just read, for auto-buy's own rules. */
/** fresh: the ping just arrived. Positions lag a new buy by minutes, so reading them can't say anything yet and would
 * only add a Data API round trip (the slow, sometimes failing call) before an auto-buy. */
export async function whyNotNow(pingId: number, { fresh = false } = {}): Promise<{ why: string | null; live?: Live }> {
  const p = await pingById(pingId);
  if (!p) return { why: "Ping not found" };
  if (p.hold) return { why: p.hold };
  if (p.grade === "thin") return { why: "Too thin to buy" }; // the board leaves these out of Waiting too
  if (p.kind !== "trade" || p.side !== "BUY" || !p.tokenId) return { why: "Not a buy: nothing to copy" };
  const sql = await db();
  const [{ n }] = (await sql`select count(*)::int as n from sig_pings where kind = 'trade' and side = 'BUY'
                             and token_id = ${p.tokenId} and wallets = ${p.wallets} and id <= ${p.id}`) as { n: number }[];
  const [{ prices, asOf }, { held, read }] = await Promise.all([livePrices([p.tokenId]),
    fresh ? { held: {} as Awaited<ReturnType<typeof positions>>["held"], read: [] as string[] } : positions(p.wallets ? [p.wallets] : [])]);
  const live = prices[p.tokenId];
  const holds = held[`${p.wallets}|${p.tokenId}`] ?? (p.wallets && read.includes(p.wallets) ? null : undefined);
  // In a trade's first 5 minutes this price can be older than the trade: 4 s after a move Gamma still shows the old price 2 times
  // in 3, after 2 minutes 1 in 4, and its answers are kept for 5 minutes (23 Dec 2026). It can't say "too late" yet; the buyer's
  // limit decides on the real order book.
  const seen = live && asOf - p.tradeTs < 300 ? { ...live, price: Math.min(live.price, p.price ?? live.price) } : live;
  return { why: notNow({ ...p, ...assess(p, seen, asOf), nowS: asOf, nthWallet: n, live, holds }), live };
}
