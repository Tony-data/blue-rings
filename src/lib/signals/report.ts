/**
 * Server only: the 11pm (Sydney) Telegram report. Approved pings (by anyone) as $50 bets bought 5 minutes after the
 * ping, what the approvable pings nobody approved would have made, and the running total. Sent once a day, by
 * whichever watcher's heartbeat first lands after 11pm.
 */
import { db } from "./db";
import { telegram, telegramConfigured } from "./phone";
import { toPing, type Ping } from "./pings";
import { copyPnl, COPY_USD, livePrices } from "./prices";
import { delayedPrices } from "./delayed";

const TZ = "Australia/Sydney";
const HOUR = 23;
const STAKE = 50;
const DAY_S = 24 * 3600;

const sydney = (d: Date) => ({
  day: d.toLocaleDateString("en-CA", { timeZone: TZ }),
  hour: Number(d.toLocaleString("en-GB", { timeZone: TZ, hour: "2-digit", hourCycle: "h23" })),
});
const usd = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toFixed(2)}`;
const pct = (pnl: number, stake: number) => (stake ? `${pnl < 0 ? "−" : "+"}${Math.abs((100 * pnl) / stake).toFixed(1)}%` : "—");

type Bet = { p: Ping; pnl: number; stake: number; real: boolean };
type Fill = { usd: number; shares: number };

/**
 * P&L of each ping: a real auto-buy at its real fill (shares worth now minus what it cost, fee included), otherwise
 * $STAKE bought at the price 5 minutes after the ping. Pings with neither yet are left out.
 */
async function bets(pings: Ping[], nowS: number, fills: Map<number, Fill> = new Map()): Promise<Bet[]> {
  const [{ prices }, delayed] = await Promise.all([livePrices(pings.map((p) => p.tokenId!)), delayedPrices(pings, nowS)]);
  return pings.flatMap((p): Bet[] => {
    const l = prices[p.tokenId!], px = delayed[p.id]?.[5], f = fills.get(p.id);
    if (!l) return [];
    if (f) return [{ p, pnl: f.shares * l.price - f.usd, stake: f.usd, real: true }];
    return px !== undefined ? [{ p, pnl: (STAKE / COPY_USD) * copyPnl(px, l.price, l.fee), stake: STAKE, real: false }] : [];
  });
}

function line(label: string, bs: Bet[]) {
  const pnl = bs.reduce((s, b) => s + b.pnl, 0), stake = bs.reduce((s, b) => s + b.stake, 0);
  const real = bs.filter((b) => b.real).length;
  return `${label}: ${bs.length} bets, $${stake.toFixed(0)} → ${usd(pnl)} (${pct(pnl, stake)})` +
    (real ? ` · ${real} really bought` : "");
}

export async function reportText(nowS = Date.now() / 1000): Promise<{ text: string; total: number }> {
  const sql = await db();
  // approvable buy pings, and whether anyone approved them
  const rows = (await sql`
    select p.*, coalesce(bool_or(d.status = 'approved'), false) as approved from sig_pings p
    left join sig_decisions d on d.ping_id = p.id
    where p.kind = 'trade' and p.side = 'BUY' and p.hold is null and p.token_id is not null
    group by p.id order by p.trade_ts`) as Record<string, unknown>[];
  const all = rows.map((r) => ({ p: toPing(r), approved: r.approved as boolean }));
  const today = all.filter((x) => x.p.tradeTs > nowS - DAY_S);
  const fills = new Map(((await sql`select ping_id, usd, shares from sig_orders
    where status = 'filled' and usd > 0 and shares > 0`) as { ping_id: number; usd: number; shares: number }[])
    .map((r) => [r.ping_id, { usd: r.usd, shares: r.shares }]));
  const approvedAll = await bets(all.filter((x) => x.approved).map((x) => x.p), nowS, fills);
  const todayIds = new Set(today.map((x) => x.p.id));
  const approvedToday = approvedAll.filter((b) => todayIds.has(b.p.id));
  const missed = await bets(today.filter((x) => !x.approved).map((x) => x.p), nowS);
  const total = approvedAll.reduce((s, b) => s + b.pnl, 0);
  const counted = new Set([...approvedToday, ...missed].map((b) => b.p.id));
  const tooNew = today.filter((x) => !counted.has(x.p.id)).length;

  const best = [...missed].sort((a, b) => b.pnl - a.pnl).slice(0, 3).filter((b) => b.pnl > 0);
  const text = [
    `Blue Rings daily report: last 24 hours`,
    `Real auto-buys at their fill; anything not bought as $${STAKE} at the price 5 min after the ping (+1¢, fee). Worth now.`,
    ``,
    line("Approved", approvedToday),
    line("Missed (skipped or not answered)", missed),
    ...(best.length ? [`Biggest misses: ${best.map((b) => `${b.p.title ?? b.p.headline} ${usd(b.pnl)}`).join("; ")}`] : []),
    ``,
    line("All approved so far", approvedAll),
    ...(tooNew ? [`${tooNew} ping${tooNew > 1 ? "s" : ""} too new to count yet.`] : []),
    `blueringspm.com/signals/results`,
  ].join("\n");
  return { text, total };
}

/** Called on every watcher heartbeat: sends today's report once, at or after 11pm Sydney time. */
export async function maybeSendReport(now = new Date()) {
  const { day, hour } = sydney(now);
  // ponytail: no watcher heartbeat between 11pm and midnight = no report that day; add a Vercel cron if that bites
  if (hour < HOUR || !(await telegramConfigured())) return;
  const sql = await db();
  const claimed = await sql`
    insert into sig_settings values ('report_day', ${day})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value
    returning key`; // atomic: two watchers' heartbeats can't both send it
  if (!claimed.length) return;
  const { text } = await reportText(now.getTime() / 1000);
  const users = (await sql`select telegram_chat_id from sig_users where telegram_chat_id is not null`) as {
    telegram_chat_id: string;
  }[];
  await Promise.all(users.map((u) =>
    telegram("sendMessage", { chat_id: u.telegram_chat_id, text, link_preview_options: { is_disabled: true } }).catch(
      (err) => console.error("report send failed", err),
    )));
}

// self-check of the Sydney clock: npx tsx src/lib/signals/report.ts
if (process.argv[1]?.endsWith("report.ts")) {
  const s = sydney(new Date("2026-12-14T12:30:00Z")); // 11:30pm AEDT (UTC+11)
  console.assert(s.day === "2026-12-14" && s.hour === 23, JSON.stringify(s));
  const w = sydney(new Date("2026-07-14T13:30:00Z")); // 11:30pm AEST (UTC+10)
  console.assert(w.day === "2026-07-14" && w.hour === 23, JSON.stringify(w));
  console.log("report self-check done");
}
