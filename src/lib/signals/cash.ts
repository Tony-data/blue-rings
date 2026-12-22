/** Server only: warns the owners before auto-buy runs out of money. On 20 Dec 2026 a $75 buy failed for lack of cash while
 *  $595 sat in shares already at 99.9¢, and nobody had been told. Cash is the account's dollars on Polygon (public). */
import { ACCOUNT, accountPositions } from "./account";
import { autoBuy } from "./autobuy";
import { db, getSetting, setSetting } from "./db";
import { telegramAll } from "./phone";
import { VERIFIED_STAKE } from "./prices";
import { rpc } from "./rulings";

const PUSD = "0xc011a7e12a19f7b1f670d46f03b03f3342e82dfb"; // Polymarket's dollar: the only one orders can spend

export async function accountCash(): Promise<number> {
  const data = "0x70a08231" + ACCOUNT.slice(2).padStart(64, "0"); // balanceOf(account)
  return Number(BigInt(await rpc<string>("eth_call", [{ to: PUSD, data }, "latest"]))) / 1e6;
}

let last = 0;

/** Every 2 minutes, from the watchers' heartbeats: one message when there's room for only one full buy, one more when
 *  there's none. Both reset once there's room for 4, so a balance hovering at the line doesn't repeat itself. */
export async function checkCash(force = false) {
  if (!force && Date.now() - last < 120_000) return;
  last = Date.now();
  if (!(await autoBuy()).on) return;
  const cash = await accountCash(), was = Number((await getSetting("cash_low")) ?? 0);
  if (cash < VERIFIED_STAKE) await setSetting("broke_at", String(Date.now() / 1000)); // health.ts: no buys is no fault then, and the nightly report says so
  const level = cash < VERIFIED_STAKE ? 2 : cash < 2 * VERIFIED_STAKE ? Math.max(was, 1) : cash < 4 * VERIFIED_STAKE ? was : 0;
  if (level === was) return;
  const sql = await db();
  const won = await sql`insert into sig_settings values ('cash_low', ${String(level)})
    on conflict (key) do update set value = excluded.value where sig_settings.value <> excluded.value returning key`; // only one server tells
  if (!won.length || level < was) return;
  const sure = (await accountPositions().catch(() => [])).filter((p) => p.status !== "CLOSED" && p.current_price >= 0.97 && p.current_value >= 1)
    .sort((a, b) => b.current_value - a.current_value);
  await telegramAll([
    level === 2 ? `💵 Out of cash for auto-buy: $${cash.toFixed(0)} left, and a full buy is $${VERIFIED_STAKE}. Those will fail until there's more.`
      : `💵 Cash is low: $${cash.toFixed(0)} left, room for one more $${VERIFIED_STAKE} auto-buy.`,
    ...(sure.length ? ["Almost-settled bets holding money:",
      ...sure.slice(0, 5).map((p) => `${p.title} · ${p.outcome}: about $${p.current_value.toFixed(0)} at ${(p.current_price * 100).toFixed(1)}¢`)] : []),
  ].join("\n"));
}
