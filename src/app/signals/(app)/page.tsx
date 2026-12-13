import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { pingsFor } from "@/lib/signals/pings";
import { delayedPrices, livePrices } from "@/lib/signals/prices";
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
  const delayed = await delayedPrices(pings, asOf);
  return <Board pings={pings} live={prices} delayed={delayed} nowS={asOf} name={user.name} phone={user.telegramLinked} />;
}
