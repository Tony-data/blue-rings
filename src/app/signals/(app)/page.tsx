import { delayedPrices } from "@/lib/signals/delayed";
import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { pingsFor } from "@/lib/signals/pings";
import { positions } from "@/lib/signals/positions";
import { livePrices, stakeFor } from "@/lib/signals/prices";
import { latestBriefs, marketOf, researchReady } from "@/lib/signals/research";
import { accountValue, boughtFor } from "@/lib/signals/account";
import { autoBuy, autoFills, autoSpent } from "@/lib/signals/autobuy";
import { AccountPnl } from "./account-pnl";
import { Board } from "./board";

export const maxDuration = 300; // "Research this" runs its brief after the response

export default function SignalsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-24 text-muted sm:px-8">Loading signals…</p>}>
      <Dashboard />
    </Suspense>
  );
}

async function Dashboard() {
  const user = await requireUser();
  const pings = await pingsFor(user.id);
  const { prices, asOf } = await livePrices(pings.flatMap((p) => (p.tokenId && p.side === "BUY" ? [p.tokenId] : [])));
  const buyers = [...new Set(pings.flatMap((p) => (p.kind === "trade" && p.side === "BUY" && p.wallets ? [p.wallets] : [])))];
  const [delayed, { held, read }, briefs, bought, auto, autoFilled, worth] = await Promise.all([
    delayedPrices(pings, asOf), positions(buyers), latestBriefs([...new Set(pings.map(marketOf))]),
    boughtFor(pings.filter((p) => p.status === "approved")),
    user.isAdmin ? Promise.all([autoBuy(), autoSpent()]).then(([a, spent]) => ({ ...a, spent })) : null,
    autoFills(pings.map((p) => p.id)), accountValue(),
  ]);
  const research = Object.fromEntries(Object.entries(briefs).map(([m, b]) => [m, { id: b.id, status: b.status, take: b.take, line: b.takeLine }]));
  return (
    <Board pings={pings} live={prices} delayed={delayed} held={held} read={read} nowS={asOf}
      name={user.name} phone={user.telegramLinked} research={research} researchOn={researchReady()}
      bought={bought} auto={auto} autoFilled={autoFilled} stake={stakeFor(worth)} account={<Suspense fallback={null}><AccountPnl /></Suspense>} />
  );
}
