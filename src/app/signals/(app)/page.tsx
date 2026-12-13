import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { pingsFor } from "@/lib/signals/pings";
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
  return <Board pings={pings} name={user.name} phone={user.telegramLinked} />;
}
