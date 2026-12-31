import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { db, getSetting } from "@/lib/signals/db";
import { listKeys } from "@/lib/signals/keys";
import { DOWN_S, watchers } from "@/lib/signals/health";
import { accountValue } from "@/lib/signals/account";
import { autoBuy, autoSpent } from "@/lib/signals/autobuy";
import { pushoverToken, telegramConfigured } from "@/lib/signals/phone";
import { SettingsForms, type Failure, type Fills, type Person, type Speed } from "./forms";

export default function SettingsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-3xl px-5 py-24 text-muted sm:px-8">Loading…</p>}>
      <Settings />
    </Suspense>
  );
}

/** A watcher that checked in lately (they call every half hour at least). Outside render, where reading the clock is fine. */
function isLive(at: number) {
  return Date.now() / 1000 - at < DOWN_S;
}

async function Settings() {
  const user = await requireUser();
  const keys = await listKeys(user.id);
  const watcher = user.isAdmin
    ? { beats: Object.values(await watchers()).sort((a, b) => b.at - a.at)
        .map((b) => ({ ...b, live: isLive(b.at) })),
        requested: Number(await getSetting("restart_request")) || null }
    : null;
  const sql = await db();
  // real buys vs the ping price: what the 5¢ allowance and the order book actually cost (fee shown by Polymarket)
  const fills = user.isAdmin
    ? ((await sql`select count(*)::int as n, coalesce(sum(o.usd), 0)::float as usd,
                    coalesce(avg(o.usd / o.shares - p.price), 0)::float as over,
                    count(*) filter (where o.via = 'auto')::int as auto
                  from sig_orders o join sig_pings p on p.id = o.ping_id
                  where o.status = 'filled' and o.usd > 0 and o.shares > 0 and p.price is not null`)[0] as Fills)
    : null;
  // every buy that didn't go through, newest first, with the buyer's own reason
  const failed = user.isAdmin
    ? ((await sql`select o.ping_id as id, extract(epoch from o.created)::float as at, coalesce(o.via, 'tap') as via, o.error,
                    p.wallets, p.outcome, p.title, p.url, p.price, p.last_fill as last, p.waited, o.ask_at_buy as ask
                  from sig_orders o join sig_pings p on p.id = o.ping_id
                  where o.status = 'failed' order by o.created desc limit 500`) as Failure[])
    : [];
  // how fast, seconds after the wallet's trade, all from the same buys (the newest 10): the ping reached the website,
  // the buyer's own computer saw the trade, it sent the order, Polymarket's fill was reported
  const speed = user.isAdmin
    ? ((await sql`
        select percentile_cont(0.5) within group (order by here)::float as here, percentile_cont(0.5) within group (order by seen)::float as seen,
               percentile_cont(0.5) within group (order by placed)::float as placed, percentile_cont(0.5) within group (order by filled)::float as filled,
               count(*)::int as n
        from (select extract(epoch from p.received) - p.trade_ts as here, (o.stages->>'seen')::float - p.trade_ts as seen,
                     coalesce((o.stages->>'sent')::float, extract(epoch from o.sent)) - p.trade_ts as placed,
                     extract(epoch from o.updated) - p.trade_ts as filled
              from sig_orders o join sig_pings p on p.id = o.ping_id
              where o.via = 'auto' and o.status = 'filled' and o.sent is not null order by o.created desc limit 10) b`)[0] as Speed)
    : null;
  const sweepRaw = user.isAdmin ? await getSetting("sweep") : null;
  const sweep = sweepRaw ? (JSON.parse(sweepRaw) as { at: number; error: string | null }) : null;
  const auto = user.isAdmin ? { ...(await autoBuy()), spent: await autoSpent(), worth: await accountValue(), fills, failed, sweep, speed } : null;
  const people = user.isAdmin
    ? ((await sql`select id, name, email, is_admin from sig_users order by id`) as Person[])
    : [];
  return (
    <SettingsForms
      people={people}
      user={user}
      bot={await telegramConfigured()}
      pushoverApp={!!(await pushoverToken())}
      watcher={watcher}
      auto={auto}
      keys={keys.map((k) => ({ ...k, created: String(k.created), last_used: k.last_used ? String(k.last_used) : null }))}
    />
  );
}
