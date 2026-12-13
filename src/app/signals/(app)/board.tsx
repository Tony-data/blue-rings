"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { Ping } from "@/lib/signals/pings";
import { decideAction } from "../actions";

const REFRESH_MS = 10_000;
const TABS = ["Waiting", "Approved", "Skipped", "Good", "Bad", "All"] as const;
type Tab = (typeof TABS)[number];

const VERDICT: Record<string, { label: string; cls: string }> = {
  good: { label: "Looks good", cls: "bg-blue text-white" },
  bad: { label: "Looks bad", cls: "bg-[#B3261E] text-white" },
  neutral: { label: "Mixed", cls: "bg-line text-ink-2" },
  exit: { label: "Exit", cls: "bg-line text-ink-2" },
  move: { label: "Fast move", cls: "bg-blue text-white" },
  thin: { label: "Too thin to buy $1,000", cls: "bg-line text-muted" },
};

function when(ts: number) {
  return new Date(ts * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

function matches(p: Ping, tab: Tab) {
  if (tab === "Waiting") return p.status === null;
  if (tab === "Approved") return p.status === "approved";
  if (tab === "Skipped") return p.status === "skipped";
  if (tab === "Good") return p.grade === "good";
  if (tab === "Bad") return p.grade === "bad";
  return true;
}

export function Board({ pings, name, phone }: { pings: Ping[]; name: string; phone: boolean }) {
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("Waiting");
  useEffect(() => {
    const id = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(id);
  }, [router]);

  const moves = pings.filter((p) => p.kind === "move");
  const trades = pings.filter((p) => p.kind !== "move");
  const shown = trades.filter((p) => matches(p, tab));
  const queue = pings.filter((p) => p.status === "approved");
  const waiting = pings.filter((p) => p.status === null && p.grade !== "thin").length;

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <section className="grid gap-6 py-14 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <p className="eyebrow text-blue">Signed in as {name}</p>
          <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Signals</h1>
          <p className="display mt-4 max-w-xl text-xl text-blue">
            Fast moves on every market and trades from watched wallets. Your approvals are yours alone.
          </p>
          {!phone && (
            <p className="mt-4 text-sm text-muted">
              Phone pings are off for you. <Link className="text-blue underline" href="/signals/settings">Link Telegram</Link>.
            </p>
          )}
        </div>
        <div className="bg-blue px-8 py-6 text-white">
          <p className="eyebrow text-white/70">Waiting for you</p>
          <p className="display text-6xl leading-none tabular">{waiting}</p>
        </div>
      </section>

      <Section id="moves" index="01" eyebrow="Every market" title="Fast moves">
        {moves.length === 0 ? (
          <Empty>No fast moves yet. Any outcome that rises 10¢ in 10 minutes shows up here.</Empty>
        ) : (
          moves.slice(0, 50).map((p) => <Row key={p.id} p={p} />)
        )}
      </Section>

      <Section id="pings" index="02" eyebrow="Watched wallets" title="Pings">
        <div role="tablist" className="mb-4 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`rounded-full border px-4 py-1.5 text-sm whitespace-nowrap ${tab === t ? "border-ink bg-ink text-white" : "border-line hover:border-ink"}`}>
              {t} <span className="tabular opacity-60">{trades.filter((p) => matches(p, t)).length}</span>
            </button>
          ))}
        </div>
        {shown.length === 0 ? <Empty>Nothing here.</Empty> : shown.map((p) => <Row key={p.id} p={p} />)}
      </Section>

      <Section id="queue" index="03" eyebrow="Approved by you" title="Your queue">
        <div className="bg-blue p-6 text-white sm:p-8">
          {queue.length === 0 ? (
            <p className="text-white/80">Nothing approved yet. Approve a ping here or on Telegram and your helper opens it on your computer.</p>
          ) : (
            queue.map((p) => (
              <div key={p.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-white/20 py-3 last:border-0">
                <span className="tabular text-sm text-white/70">{when(p.tradeTs)}</span>
                <a href={p.url} target="_blank" rel="noreferrer" className="flex-1 underline-offset-4 hover:underline">{p.headline}</a>
                <span className="eyebrow text-white/70">{p.done ? "Opened on your computer" : "Waiting for your helper"}</span>
              </div>
            ))
          )}
        </div>
      </Section>
    </div>
  );
}

function Section({ id, index, eyebrow, title, children }: { id: string; index: string; eyebrow: string; title: string; children: React.ReactNode }) {
  return (
    <section id={id} className="scroll-mt-24 py-10">
      <p className="eyebrow text-blue">{index} / {eyebrow}</p>
      <h2 className="display mt-2 mb-6 text-4xl leading-none sm:text-5xl">{title}</h2>
      <div className="border-t border-line">{children}</div>
    </section>
  );
}

function Empty({ children }: { children: React.ReactNode }) {
  return <p className="py-8 text-muted">{children}</p>;
}

function Row({ p }: { p: Ping }) {
  const v = VERDICT[p.grade ?? ""] ?? VERDICT.neutral;
  const thin = p.grade === "thin";
  const [title, ...rest] = p.body.split("\n");
  return (
    <article className={`grid gap-3 border-b border-line py-5 md:grid-cols-[8rem_1fr_auto] ${thin ? "opacity-60" : ""}`}>
      <div className="tabular text-sm text-muted">{when(p.tradeTs)}</div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`eyebrow rounded-full px-2.5 py-1 ${v.cls}`}>{v.label}</span>
          {p.status && <span className="eyebrow text-muted">{p.status} · {p.decidedVia}</span>}
        </div>
        <a href={p.url} target="_blank" rel="noreferrer" className="display mt-2 block text-2xl leading-tight hover:text-blue">{p.headline}</a>
        <p className="mt-1 text-ink-2">{title}</p>
        {rest.length > 0 && <p className="mt-1 text-sm whitespace-pre-line text-muted">{rest.join("\n")}</p>}
        {p.reasons.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-sm">
            {p.reasons.map(([sign, text], i) => (
              <li key={i} className={sign === "+" ? "text-blue" : sign === "-" ? "text-[#B3261E]" : "text-muted"}>
                {sign || "·"} {text}
              </li>
            ))}
          </ul>
        )}
      </div>
      {p.status === null && !thin && (
        <div className="flex items-start gap-2">
          <form action={decideAction.bind(null, p.id, "approved")}>
            <button className="rounded-full bg-blue px-5 py-2 text-sm font-medium text-white hover:bg-blue-deep">Approve</button>
          </form>
          <form action={decideAction.bind(null, p.id, "skipped")}>
            <button className="rounded-full border border-line px-5 py-2 text-sm hover:border-ink">Skip</button>
          </form>
        </div>
      )}
    </article>
  );
}
