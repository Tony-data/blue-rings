import { Suspense } from "react";
import type { Metadata } from "next";
import { requireUser } from "@/lib/signals/auth";
import { db } from "@/lib/signals/db";
import { PairButton } from "./pair-button";

export const metadata: Metadata = { title: "Blue Rings · Connect a computer" };

export default function PairPage({ searchParams }: PageProps<"/signals/pair">) {
  return (
    <main className="mx-auto max-w-lg px-5 py-24">
      <p className="eyebrow text-blue">Blue Rings / Signals</p>
      <h1 className="display mt-3 text-5xl leading-none">Connect a computer</h1>
      <Suspense fallback={<p className="mt-6 text-muted">Loading…</p>}>
        <Pair searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Pair({ searchParams }: { searchParams: PageProps<"/signals/pair">["searchParams"] }) {
  const user = await requireUser();
  const id = (await searchParams).id;
  const sql = await db();
  const rows = (await sql`select code, payload from sig_pairs where id = ${typeof id === "string" ? id : ""} and expires > now()`) as {
    code: string;
    payload: string | null;
  }[];
  if (!rows[0]) return <p className="mt-6 text-ink-2">This request has expired. Press Connect on the computer again.</p>;
  if (rows[0].payload) return <p className="mt-6 text-blue">Approved. The computer is connecting now.</p>;
  return (
    <>
      <p className="mt-6 text-ink-2">
        A computer is asking to connect to {user.isAdmin ? "Signals as the watcher and your approve helper" : "your approvals"}.
        Check it shows the same code:
      </p>
      <p className="display mt-4 text-6xl tracking-[0.2em] text-blue tabular">{rows[0].code}</p>
      <PairButton id={id as string} />
    </>
  );
}
