import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { getSetting } from "@/lib/signals/db";
import { gist, rulings, tally, type Lean } from "@/lib/signals/rulings";

const LEAN: Record<Lean, { label: string; cls: string }> = {
  plain: { label: "Common sense", cls: "bg-blue text-white" },
  technical: { label: "Technicality", cls: "bg-red text-white" },
  unclear: { label: "Can't say", cls: "bg-line text-ink-2" },
};

export default function RulingsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-24 text-muted sm:px-8">Loading rulings…</p>}>
      <Rulings />
    </Suspense>
  );
}

const day = (s: number) => new Date(s * 1000).toLocaleDateString("en-AU", { timeZone: "UTC", day: "numeric", month: "short", year: "numeric" });

async function Rulings() {
  await requireUser();
  const checked = Number(await getSetting("rulings_checked"));
  const all = await rulings(), { since, before } = tally(all);
  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <section className="py-14">
        <p className="eyebrow text-blue">How Polymarket settles arguments</p>
        <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Rulings</h1>
        <dl className="mt-8 grid max-w-2xl gap-px border border-line bg-line sm:grid-cols-2">
          {([["Since 1 October 2026", since], ["14 June to 30 September", before]] as const).map(([name, t]) => (
            <div key={name} className="bg-surface p-5">
              <dt className="text-sm text-muted">{name}</dt>
              <dd className="display mt-1 text-4xl leading-none">{t.plain} of {t.clear}</dd>
              <dd className="mt-2 text-sm text-ink-2">clear rulings went the common-sense way{t.clear ? ` (${Math.round((100 * t.plain) / t.clear)}%)` : ""}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-5 max-w-2xl text-ink-2">
          Common sense means the ruling matches what most people would say happened. A technicality means it turned on strict
          wording. Claude judges each one. It&apos;s a small sample, so the shift could still be luck. Auto-buy doesn&apos;t use it.
        </p>
        <p className="mt-3 max-w-2xl text-sm text-muted">
          New rulings on markets we&apos;ve pinged in the last 30 days appear here within minutes and are judged the next morning. Owners get a Telegram message when
          Polymarket warns of a ruling, rules, or a result is disputed on a bet the account holds.
          {" "}Last checked {checked ? new Date(checked * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit" }) : "never"} (Sydney).
        </p>
      </section>
      <div className="border-t border-line">
        {all.map((r) => (
          <article key={r.id ?? `h${r.at}${r.title}`} className="border-b border-line py-5">
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
              <span className="tabular">{day(r.at)}</span>
              {r.lean ? <span className={`eyebrow rounded-full px-2.5 py-1 ${LEAN[r.lean].cls}`}>{LEAN[r.lean].label}</span> : <span>New, not judged yet</span>}
              {r.side && <span>Ruled {r.side}</span>}
            </div>
            <h2 className="mt-2 text-lg font-medium leading-snug">{r.title}</h2>
            <p className="mt-1 max-w-3xl text-ink-2">{r.why ?? (r.text && gist(r.text))}</p>
          </article>
        ))}
      </div>
    </div>
  );
}
