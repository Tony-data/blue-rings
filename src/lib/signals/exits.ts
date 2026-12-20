/** Server only: tells the owners when a wallet we copied gets out of a bet the account still holds (Ando, 20 Dec 2026).
 *  Getting out = selling, in however many pieces, or buying the other side: on Teyonah Parris / Monica Rambeau aenews2
 *  bought as much Yes as it held No, and Car sold in 14 pieces under $1,000, so neither showed up as a sell ping.
 *  It only tells: selling along didn't reliably beat holding in our tests (pmt-research FINDINGS, "Cutting losers and
 *  following exits"), so nothing is sold. */
import { ACCOUNT, accountPositions, type Pos } from "./account";
import { db } from "./db";
import { telegramAll } from "./phone";
import { getJson } from "./pmfetch";

export type Fill = { token_id: string; side: string; size: number; price: number; timestamp: number };

/** How much of its biggest holding a wallet still has (1 = all, 0 = none), how it mostly got out, and the average price
 *  its way out since that peak was worth for our side. Null if it never held any. */
// ponytail: trades only; shares a wallet merged, split or converted aren't seen, though a switch shows up as its buys
export function stillIn(fills: Fill[], token: string) {
  let net = 0, peak = 0, sold = 0, switched = 0, value = 0;
  for (const f of [...fills].sort((a, b) => a.timestamp - b.timestamp)) {
    const ours = f.token_id === token, inward = ours === (f.side === "BUY");
    net += inward ? f.size : -f.size;
    if (net >= peak) { peak = net; sold = switched = value = 0; continue; }
    if (inward) continue;
    if (ours) sold += f.size; else switched += f.size;
    value += f.size * (ours ? f.price : 1 - f.price);
  }
  if (peak <= 0) return null;
  const out = sold + switched;
  return { left: Math.max(net, 0) / peak, switched: switched > sold, price: out ? value / out : null };
}

const cents = (p: number) => `${(p * 100).toFixed(1)}¢`;

export function exitText(who: string, s: NonNullable<ReturnType<typeof stillIn>>, p: Pos) {
  const what = s.left <= 0.1 ? "got out of" : `cut ${Math.round((1 - s.left) * 100)}% of`;
  return `🚪 ${who} ${what} a bet we hold\n${p.title} · ${p.outcome}\n` +
    `${s.switched ? "They bought the other side" : "They sold"}${s.price === null ? "" : `, worth about ${cents(s.price)} a share to us`}.\n` +
    `We have ${Math.round(p.current_size)} shares: paid ${cents(p.avg_price)}, now ${cents(p.current_price)} ($${p.current_value.toFixed(0)}).\n` +
    "Nothing is sold for you: in our tests, selling when they did didn't reliably beat holding." +
    (p.event_slug ? `\nhttps://polymarket.com/event/${p.event_slug}${p.slug ? `/${p.slug}` : ""}` : "");
}

let last = 0;

/** About once a minute, from the watchers' heartbeats. Each wallet is reported twice at most per bet: once half is gone
 *  and once nearly all is; buying back in resets that. */
export async function checkExits(force = false) {
  if (!force && Date.now() - last < 60_000) return;
  last = Date.now();
  // at 99¢+ or under 1¢ the bet is decided, and wallets cash out of those all the time
  const held = (await accountPositions()).filter((p) => p.status === "OPEN" && p.current_size >= 1 && p.current_price > 0.01 && p.current_price < 0.99);
  if (!held.length) return;
  const sql = await db();
  const copied = (await sql`
    select distinct p.token_id, w.wallet, w.label from sig_pings p join sig_wallets w on w.label = p.wallets and w.state = 'active'
    where p.kind = 'trade' and p.side = 'BUY' and w.wallet is not null and p.token_id = any(${held.map((p) => p.token_id)})`) as
    { token_id: string; wallet: string; label: string }[];
  for (const c of copied) {
    const p = held.find((x) => x.token_id === c.token_id)!;
    if (!p.condition_id || c.wallet.toLowerCase() === ACCOUNT) continue;
    try {
      // ponytail: newest 500 fills; a wallet with more in one market would look as if it started later
      const got = (await getJson(`https://data-api.polymarket.com/v2/activity?user=${c.wallet}&condition_id=${p.condition_id}&type=TRADE&limit=500`)) as { data?: Fill[] };
      const s = stillIn(got.data ?? [], c.token_id);
      if (!s) continue;
      if (s.left > 0.6) await sql`delete from sig_exits where token_id = ${c.token_id} and wallet = ${c.wallet}`;
      if (s.left > 0.5) continue;
      // whichever server instance records it first sends it
      const level = s.left <= 0.1 ? 2 : 1;
      const won = (await sql`insert into sig_exits (token_id, wallet, level) values (${c.token_id}, ${c.wallet}, ${level})
        on conflict (token_id, wallet) do update set level = excluded.level, at = now() where sig_exits.level < excluded.level
        returning level`) as unknown[];
      if (won.length) await telegramAll(exitText(c.label, s, p));
    } catch (err) {
      console.error("exit check", c.label, err); // one wallet's read failing must not stop the rest
    }
  }
}
