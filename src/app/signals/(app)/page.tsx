import { delayedPrices } from "@/lib/signals/delayed";
import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { pingsFor } from "@/lib/signals/pings";
import { positions } from "@/lib/signals/positions";
import { livePrices } from "@/lib/signals/prices";
import { Board } from "./board";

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
  const [delayed, { held, read }] = await Promise.all([delayedPrices(pings, asOf), positions(buyers)]);
  return (
    <Board pings={pings} live={prices} delayed={delayed} held={held} read={read} nowS={asOf}
      name={user.name} phone={user.telegramLinked} />
  );
}
