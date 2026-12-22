/**
 * Server only: the 11pm (Sydney) Telegram report. What the trading account really bought in the last 24 hours and its
 * real P&L (Polymarket's own data, fees included), what the approvable pings it didn't buy would have made at auto-buy's stake,
 * and any mismatch between approvals and real buys. Its first line says whether everything works (health.ts). Sent once
 * a day, by whichever watcher's heartbeat first lands after 11pm, or in the morning if none was on that night.
 */
import { db } from "./db";
import { healthLine } from "./health";
import { sendText, telegramConfigured } from "./phone";
import { toPing, type Ping } from "./pings";
import { copyPnl, COPY_USD, livePrices, stakeFor } from "./prices";
import { delayedPrices } from "./delayed";
import { accountPositions, accountTrades, accountValue, netPnl, pnlHistory } from "./account";

const TZ = "Australia/Sydney";
const HOUR = 23;
const DAY_S = 24 * 3600;

const sydney = (d: Date) => ({
  day: d.toLocaleDateString("en-CA", { timeZone: TZ }),
  hour: Number(d.toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" })),
});
const usd = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toFixed(2)}`;
const pct = (pnl: number, stake: number) => (stake ? `${pnl < 0 ? "−" : "+"}${Math.abs((100 * pnl) / stake).toFixed(1)}%` : "—");

type Bet = { p: Ping; pnl: number; stake: number };

/** What each ping would have made at auto-buy's stake, bought at the price 5 minutes after it (+1¢, fee). Too-new pings left out. */
async function bets(pings: Ping[], nowS: number, stake: number): Promise<Bet[]> {
  const [{ prices }, delayed] = await Promise.all([livePrices(pings.map((p) => p.tokenId!)), delayedPrices(pings, nowS)]);
  return pings.flatMap((p): Bet[] => {
    const l = prices[p.tokenId!], px = delayed[p.id]?.[5];
    return l && px !== undefined ? [{ p, pnl: (stake / COPY_USD) * copyPnl(px, l.price, l.fee), stake }] : [];
  });
}

function line(label: string, bs: Bet[]) {
  const pnl = bs.reduce((s, b) => s + b.pnl, 0), stake = bs.reduce((s, b) => s + b.stake, 0);
  return `${label}: ${bs.length} bets, $${stake.toFixed(0)} → ${usd(pnl)} (${pct(pnl, stake)})`;
}

/** All auto-buys so far, and how far luck alone moves such a total: results scatter by about 1.7 per $1 of one buy, buys on
 *  one event counted together (669 rebuilt buys, Jun-Dec 2026). Never says "normal": "worse than luck explains" starts at
 *  -$992 after 20 buys and -$2,071 after 100, more than the whole account ($891, 23 Dec 2026), so an account losing its
 *  money would have read "normal luck" to the end. */
export function luckLine(n: number, put: number, made: number): string {
  const swing = (1.7 * put) / Math.sqrt(n);
  return `Auto-buys so far: ${n}, $${put.toFixed(0)} in, ${usd(made)} (${pct(made, put)}). ` +
    (made < 0.045 * put - 2.33 * swing ? "Worse than luck explains 99 times in 100: look at the rules." // plan: +4.5c per $1
      : `Luck alone moves this by about $${swing.toFixed(0)} either way, sometimes twice that.`);
}

export async function reportText(nowS = Date.now() / 1000): Promise<{ text: string; total: number | null }> {
  const sql = await db();
  const since = nowS - DAY_S;
  // approvable buy pings of the last week (to match real buys to), and whether anyone approved them
  const rows = (await sql`
    select p.*, coalesce(bool_or(d.status = 'approved'), false) as approved from sig_pings p
    left join sig_decisions d on d.ping_id = p.id
    where p.kind = 'trade' and p.side = 'BUY' and p.hold is null and p.token_id is not null
      and p.trade_ts > ${Math.floor(nowS - 7 * DAY_S)}
    group by p.id order by p.trade_ts`) as Record<string, unknown>[];
  const pings = rows.map((r) => ({ p: toPing(r), approved: r.approved as boolean }));
  const [trades, positions, { dayStart }] = await Promise.all([
    accountTrades().catch(() => null), accountPositions().catch(() => null), pnlHistory(),
  ]);
  const health = await healthLine().catch((err) => `⚠️ The health check itself failed: ${String(err).slice(0, 200)}`);
  if (!trades || !positions) {
    return { text: `Blue Rings daily report\n${health}\nPolymarket couldn't be read tonight, so there's no account summary.`, total: null };
  }

  // the account's real buys in the last 24 hours, one line per outcome
  const byToken = new Map<string, { title: string; outcome: string; usd: number; shares: number }>();
  for (const t of trades.filter((t) => t.side === "BUY" && t.timestamp > since)) {
    const b = byToken.get(t.token_id) ?? { title: t.title, outcome: t.outcome, usd: 0, shares: 0 };
    b.usd += t.size * t.price;
    b.shares += t.size;
    byToken.set(t.token_id, b);
  }
  const pinged = new Set(pings.map((x) => x.p.tokenId));
  const bought = [...byToken].map(([token, b]) => {
    const pos = positions.find((p) => p.token_id === token);
    const held = pos?.current_size || pos?.total_size; // closed: current_size is 0
    const fee = pos?.entry_fees_usdc && held ? (pos.entry_fees_usdc * b.shares) / held : 0;
    const pnl = pos ? b.shares * pos.current_price - b.usd - fee : null;
    return `• ${b.outcome} · ${b.title}: $${b.usd.toFixed(2)} → ${pnl === null ? "?" : `${usd(pnl)} (${pct(pnl, b.usd)})`}` +
      (pinged.has(token) ? "" : " · no ping (bought by hand)");
  });

  // a ping counts as bought when the account bought that outcome at or after the ping
  const today = pings.filter((x) => x.p.tradeTs > since);
  const notBought = today.filter((x) => !trades.some((t) => t.side === "BUY" && t.token_id === x.p.tokenId && t.timestamp >= x.p.tradeTs));
  const worth = await accountValue(), stake = stakeFor(worth), missed = await bets(notBought.map((x) => x.p), nowS, stake);
  const approvedNotBought = notBought.filter((x) => x.approved);
  const best = [...missed].sort((a, b) => b.pnl - a.pnl).slice(0, 3).filter((b) => b.pnl > 0);
  const tooNew = notBought.length - missed.length;
  const total = positions.reduce((s, p) => s + netPnl(p), 0);
  const autos = (await sql`select p.token_id, count(*)::int as n, sum(coalesce(nullif(o.usd, 0), o.stake))::float as usd
    from sig_orders o join sig_pings p on p.id = o.ping_id where o.via = 'auto' and o.status = 'filled' group by 1`.catch(() => [])) as
    { token_id: string; n: number; usd: number }[]; // an extra: the report goes out without it
  const n = autos.reduce((s, a) => s + a.n, 0), put = autos.reduce((s, a) => s + a.usd, 0);
  const made = positions.filter((p) => autos.some((a) => a.token_id === p.token_id)).reduce((s, p) => s + netPnl(p), 0);

  const text = [
    `Blue Rings daily report: last 24 hours`,
    health,
    `Account (real, from Polymarket, fees included): all time ${usd(total)} · today ${usd(total - dayStart)}`,
    `A bet is $${stake} now: ${worth === null ? "what the account is worth hasn't been read for a day" : `cash + open bets are worth $${worth.toFixed(0)}`}`,
    ...(n >= 20 ? [luckLine(n, put, made)] : []),
    ``,
    bought.length ? `Bought (${bought.length}):\n${bought.join("\n")}` : `Bought: nothing.`,
    ``,
    `Pings you could approve: ${today.length} · bought ${today.length - notBought.length}`,
    line(`Not bought, at $${stake} each (price 5 min after, +1¢, fee)`, missed),
    ...(best.length ? [`Biggest misses: ${best.map((b) => `${b.p.title ?? b.p.headline} ${usd(b.pnl)}`).join("; ")}`] : []),
    ...(tooNew > 0 ? [`${tooNew} ping${tooNew > 1 ? "s" : ""} too new to count yet.`] : []),
    ...(approvedNotBought.length
      ? [``, `⚠️ Approved but not bought on Polymarket: ${approvedNotBought.map((x) => x.p.title ?? x.p.headline).join("; ")}`]
      : []),
    `blueringspm.com/signals/results`,
  ].join("\n");
  return { text, total };
}

/** The Sydney day whose 11pm was the last to pass. */
export const reportDue = (now: Date) => sydney(new Date(now.getTime() - HOUR * 3600_000)).day; // an hour off on the two clock-change days

let done = ""; // the last day this server instance knows is sent: saves a query on almost every heartbeat

/** Called on every watcher heartbeat: sends the last 11pm's report once. */
export async function maybeSendReport(now = new Date()) {
  const day = reportDue(now);
  if (day === done || !(await telegramConfigured())) return;
  const sql = await db();
  if ((await sql`select 1 from sig_settings where key = 'report_day' and value = ${day}`).length) { done = day; return; } // sent
  // build it before claiming the day: a failure (Polymarket down, a bad query) leaves the day unclaimed, so the next
  // heartbeat tries again instead of the report silently never going out
  // ponytail: a report that keeps failing is retried every heartbeat; add backoff if that ever costs
  const { text } = await reportText(now.getTime() / 1000);
  const claimed = await sql`
    insert into sig_settings values ('report_day', ${day})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value
    returning key`; // atomic: two watchers' heartbeats can't both send it
  if (!claimed.length) return;
  const users = (await sql`select telegram_chat_id from sig_users where telegram_chat_id is not null`) as {
    telegram_chat_id: string;
  }[];
  await sendText(users.map((u) => u.telegram_chat_id), text);
}

// self-check of the Sydney clock: npx tsx src/lib/signals/report.ts
if (process.argv[1]?.endsWith("report.ts")) {
  const s = sydney(new Date("2026-12-14T12:30:00Z")); // 11:30pm AEDT (UTC+11)
  console.assert(s.day === "2026-12-14" && s.hour === 23, JSON.stringify(s));
  const w = sydney(new Date("2026-07-14T13:30:00Z")); // 11:30pm AEST (UTC+10)
  console.assert(w.day === "2026-07-14" && w.hour === 23, JSON.stringify(w));
  console.assert(reportDue(new Date("2026-12-14T11:59:00Z")) === "2026-12-13" && reportDue(new Date("2026-12-14T12:01:00Z")) === "2026-12-14");
  console.assert(luckLine(100, 5900, -1800).includes("about $1003 either way") && luckLine(100, 5900, -2200).includes("look at the rules"), luckLine(100, 5900, -1800));
  console.log("report self-check done");
}
