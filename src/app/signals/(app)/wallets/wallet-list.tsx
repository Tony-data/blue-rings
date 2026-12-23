"use client";

import { useRouter } from "next/navigation";
import { useActionState, useEffect } from "react";
import type { Profile, WatchedWallet } from "@/lib/signals/wallets";
import { TOP_STAKE, isVerified, needsTap } from "@/lib/signals/prices";
import { addWalletAction, removeWalletAction, type FormState } from "../../actions";
import { someone } from "../../someone";

const initial: FormState = { error: null, tries: 0 };

function money(n: number, sign = false) {
  const s = Math.abs(n) >= 1e6 ? `$${(Math.abs(n) / 1e6).toFixed(2)}M` : `$${Math.round(Math.abs(n)).toLocaleString()}`;
  return n < 0 ? `−${s}` : sign && n > 0 ? `+${s}` : s;
}

function ago(ts: number) {
  const s = Date.now() / 1000 - ts;
  for (const [unit, n] of [["d", 86400], ["h", 3600], ["m", 60]] as const) if (s >= n) return `${Math.round(s / n)}${unit} ago`;
  return "just now";
}

export function WalletList({ wallets, owner }: { wallets: WatchedWallet[]; owner: boolean }) {
  const router = useRouter();
  const [state, run, pending] = useActionState(addWalletAction, initial);
  const waiting = wallets.some((w) => w.state === "pending");
  useEffect(() => {
    const id = setInterval(() => someone() && router.refresh(), waiting ? 5_000 : 60_000);
    return () => clearInterval(id);
  }, [router, waiting]);
  const active = wallets.filter((w) => w.state === "active");

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <section className="py-14">
        <p className="eyebrow text-blue">Shared by everyone on Signals</p>
        <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Wallets</h1>
        <p className="display mt-4 max-w-xl text-xl text-blue">
          {active.length} wallet{active.length === 1 ? "" : "s"} watched. When one of them trades, everyone gets a ping.
        </p>
      </section>

      {owner && <form action={run} className="border-t border-line py-8">
        <label htmlFor="who" className="eyebrow text-muted">Add a wallet: Polymarket username, profile link or 0x address</label>
        <div className="mt-3 flex flex-wrap gap-3">
          <input id="who" name="who" required maxLength={200} autoComplete="off"
            placeholder="e.g. seal7  or  polymarket.com/@seal7  or  0x2b9d…"
            className="min-w-0 flex-1 border border-line bg-surface px-4 py-3 outline-none focus:border-blue" />
          <button disabled={pending}
            className="rounded-full bg-blue px-6 py-3 text-sm font-medium text-white hover:bg-blue-deep disabled:opacity-60">
            {pending ? "Adding…" : "Add wallet"}
          </button>
        </div>
        {state.error && <p className="mt-3 text-sm text-red">{state.error}</p>}
        {state.message && <p className="mt-3 text-sm text-blue">{state.message}</p>}
      </form>}

      {wallets.length === 0 && (
        <p className="border-t border-line py-8 text-muted">No wallets yet. Your Mac adds its current list once it&apos;s connected.</p>
      )}
      <Group title="Hand-checked" wallets={wallets.filter((w) => isVerified(w.label) && !needsTap(w.label))} owner={owner}
        note={`Picked by Ando and Tony. Auto-bought at $${TOP_STAKE} a ping (less when the account is small).`} />
      <Group title="Trial" wallets={wallets.filter((w) => !isVerified(w.label) && !needsTap(w.label))} owner={owner}
        note={`Picked by Claude from the wallet search (and any wallet not hand-checked). Auto-bought like the others. Checked once a month on its whole record: one that falls below the average wallet is dropped.`} />
      <Group title="Tap to buy" wallets={wallets.filter((w) => needsTap(w.label))} owner={owner}
        note="Followed, but auto-buy skips them: copying their bets lost money when we tested it. Approve still buys." />
    </div>
  );
}

function Group({ title, note, wallets, owner }: { title: string; note: string; wallets: WatchedWallet[]; owner: boolean }) {
  if (!wallets.length) return null;
  return (
    <section className="border-t border-line pt-10">
      <p className="eyebrow text-blue">{title} · {wallets.length}</p>
      <p className="mt-2 max-w-2xl text-sm text-muted">{note}</p>
      <div className="mt-4 border-t border-line">
        {wallets.map((w) => <Card key={w.id} w={w} owner={owner} />)}
      </div>
    </section>
  );
}

function Card({ w, owner }: { w: WatchedWallet; owner: boolean }) {
  const remove = owner && (
    <form action={removeWalletAction.bind(null, w.id)}>
      <button className="rounded-full border border-line px-4 py-1.5 text-sm text-muted hover:border-ink hover:text-ink"
        aria-label={`Stop watching ${w.label ?? w.query}`}>Remove</button>
    </form>
  );
  if (w.state !== "active" || !w.wallet) {
    return (
      <article className="flex flex-wrap items-center gap-4 border-b border-line py-6">
        <div className="min-w-0 flex-1">
          <p className="display text-2xl leading-tight break-all">{w.query}</p>
          <p className={`mt-1 text-sm ${w.state === "failed" ? "text-red" : "text-muted"}`}>
            {w.state === "failed" ? w.error : "Waiting for your Mac to look it up…"}
          </p>
        </div>
        {remove}
      </article>
    );
  }
  const p = w.profile;
  return (
    <article className="border-b border-line py-7">
      <div className="flex flex-wrap items-start gap-4">
        <div className="min-w-0 flex-1">
          <a href={`https://polymarket.com/profile/${w.wallet}`} target="_blank" rel="noreferrer"
            className="display text-3xl leading-tight hover:text-blue">{w.label}</a>
          <p className="mt-1 text-sm text-muted tabular">
            {w.wallet.slice(0, 6)}…{w.wallet.slice(-4)}
            {p?.last_trade ? ` · last trade ${ago(p.last_trade)}` : ""}
            {p?.joined ? ` · joined ${new Date(p.joined * 1000).toLocaleDateString(undefined, { month: "short", year: "numeric" })}` : ""}
            {w.addedBy ? ` · added by ${w.addedBy}` : ""}
          </p>
        </div>
        {remove}
      </div>
      {p ? <Stats p={p} /> : <p className="mt-4 text-sm text-muted">Stats arrive from your Mac within a few minutes.</p>}
    </article>
  );
}

function Stats({ p }: { p: Profile }) {
  const k = p.skill;
  const z = k.judged ? `${k.z >= 0 ? "+" : "−"}${Math.abs(k.z).toFixed(2)}` : "—";
  const stats: [string, string, string, boolean][] = [
    [money(p.all_time_pnl, true), "All-time P&L", "", p.all_time_pnl > 0],
    [z, "Skill (z-score)",
      k.judged ? `over ${Math.round(k.n_eff)} effective bets, ${k.n_bets} finished` : `too few bets to judge (${k.n_eff.toFixed(1)})`,
      k.judged && k.z >= 2],
    [money(p.cash + p.positions_value), "Balance", `${money(p.cash)} cash + ${money(p.positions_value)} in ${p.open_positions} open`, false],
    [p.trade_count.toLocaleString(), "Trades", `in ${p.markets_traded.toLocaleString()} markets`, false],
    [money(p.volume_usd), "Volume", "", false],
    [money(k.pnl, true), "P&L on finished bets", `${money(k.staked)} staked`, k.pnl > 0],
  ];
  return (
    <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 sm:grid-cols-3 lg:grid-cols-6">
      {stats.map(([n, l, sub, good]) => (
        <div key={l} className="flex flex-col-reverse justify-end">
          {sub && <p className="mt-1 text-xs text-muted">{sub}</p>}
          <dt className="eyebrow mt-2 text-muted">{l}</dt>
          <dd className={`display text-2xl leading-none tabular ${good ? "text-blue" : ""}`}>{n}</dd>
        </div>
      ))}
    </dl>
  );
}
