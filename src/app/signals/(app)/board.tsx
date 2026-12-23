"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useEffect, useState } from "react";
import type { Bought } from "@/lib/signals/account";
import type { Ping } from "@/lib/signals/pings";
import type { Held } from "@/lib/signals/positions";
import track from "@/lib/signals/track-record.json";
import { assess, copyPnl, COPY_USD, COST, DELAYS, notNow, orderUrl, pastEnd, POSITIONS_LAG_S, type Delayed, type Live } from "@/lib/signals/prices";
import { TAKE } from "@/lib/signals/research-take";
import { autoBuyAction, decideAction, researchAction } from "../actions";
import { someone } from "../someone";

const REFRESH_MS = 60_000; // prices, while someone is there; new pings refresh at once via the live badge (signals:latest)
const TABS = ["Waiting", "Missed", "Finished", "Approved", "Skipped", "Good", "Bad", "All"] as const;
type Tab = (typeof TABS)[number];

const VERDICT: Record<string, { label: string; cls: string }> = {
  good: { label: "Looks good", cls: "bg-blue text-white" },
  bad: { label: "Looks bad", cls: "bg-red text-white" },
  neutral: { label: "Mixed", cls: "bg-line text-ink-2" },
  exit: { label: "Exit", cls: "bg-line text-ink-2" },
  move: { label: "Fast move", cls: "bg-blue text-white" },
  thin: { label: "Too thin to buy $1,000", cls: "bg-line text-muted" },
  own: { label: "Our own find", cls: "bg-blue text-white" },
};

function when(ts: number) {
  return new Date(ts * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

type Seen = Ping & ReturnType<typeof assess> & {
  research?: Research; researchOn: boolean;
  now: number | null; delayed: Delayed; live?: Live;
  nth: number; nthWallet: number; // this is the nth buy ping on this outcome (any wallet / this wallet)
  holds?: Held | null; // the wallet's position now: null = it no longer holds any; undefined = unknown
  nowS: number;
};

const ord = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;

function until(s: number) {
  const d = s / 86400;
  return d < 1 ? `${Math.max(1, Math.round(s / 3600))}h` : d < 60 ? `${Math.round(d)} days` : `${Math.round(d / 30)} months`;
}

/** Pile-up, is the wallet still in, and when the market ends: the context for a buy ping. */
function context(p: Seen): string[] {
  if (p.kind !== "trade" || p.side !== "BUY") return [];
  const out: string[] = [];
  if (p.nth > 1)
    out.push(`${ord(p.nth)} buy ping on this outcome${p.nthWallet > 1 ? ` (${p.wallets}'s ${ord(p.nthWallet)})` : ""}`);
  if (p.holds) out.push(`${p.wallets} still holds $${Math.round(p.holds.value).toLocaleString()} here, avg ${cents(p.holds.avg)}`);
  else if (p.holds === null && !p.live?.closed && p.nowS - p.tradeTs > POSITIONS_LAG_S) out.push(`${p.wallets} no longer holds this`);
  const l = p.live;
  if (l && !l.closed && l.end)
    out.push(!pastEnd(l, p.nowS) ? `Ends in ${until(l.end - p.nowS)}` : l.review ? "In review, still trading" : "Past its listed end date, still trading");
  if (l && !l.closed && l.liquidity !== null) out.push(`$${Math.round(l.liquidity / 1000).toLocaleString()}k liquidity`);
  return out;
}

function cents(x: number) {
  return `${(x * 100).toFixed(1)}¢`;
}

function money(x: number) {
  return `${x < 0 ? "−" : "+"}$${Math.abs(Math.round(x)).toLocaleString()}`;
}

type Stat = { n: number; avg: number; win: number };
const CELLS = track.cells as Record<string, Stat>;
const WALLETS = track.wallets as Record<string, Stat>;

function band(price: number) {
  return price <= 0.1 ? "<=10c" : price <= 0.5 ? "10-50c" : price <= 0.85 ? "50-85c" : price <= 0.93 ? "85-93c" : "93c+";
}

/** "Pings like this" from the backtest: this wallet in this price band, else the wallet overall, if there are enough. */
function history(p: Seen): { what: string; s: Stat } | null {
  if (p.kind !== "trade" || p.side !== "BUY" || p.price === null || !p.wallets) return null;
  const b = band(p.price);
  const cell = CELLS[`${p.wallets}|${b}`];
  if (cell && cell.n >= track.min_n) return { what: `${p.wallets} at ${b.replace("c", "¢")}`, s: cell };
  const all = WALLETS[p.wallets];
  return all && all.n >= track.min_n ? { what: `${p.wallets}, all prices`, s: all } : null;
}

function matches(p: Seen, tab: Tab) {
  const open = p.status === null && p.grade !== "thin" && !p.hold;
  if (tab === "Waiting") return open && !p.late;
  const finished = !!p.live?.closed; // resolved: a market past its listed end date still trades (pastEnd)
  if (tab === "Missed") return open && !!p.late && p.side === "BUY" && !finished; // too late now, market still open
  if (tab === "Finished") return open && p.side === "BUY" && finished; // not acted on, and the market is over

  if (tab === "Approved") return p.status === "approved";
  if (tab === "Skipped") return p.status === "skipped";
  if (tab === "Good") return p.grade === "good";
  if (tab === "Bad") return p.grade === "bad";
  return true;
}

export type Research = { id: number; status: "working" | "done" | "failed"; take: string | null; line: string | null };

export function Board({ pings: raw, live, delayed, held, read, nowS, name, phone, research, researchOn, account, stake, bought, auto, autoFilled = {} }: {
  pings: Ping[]; live: Record<string, Live>; delayed: Record<number, Delayed>;
  held: Record<string, Held>; read: string[]; nowS: number; name: string; phone: boolean;
  research: Record<string, Research>; researchOn: boolean;
  account?: React.ReactNode; // the trading account's P&L (server-rendered)
  stake: number; // what a bet costs now (prices.ts stakeFor)
  auto?: { on: boolean; cap: number; spent: number } | null; // owners only: the "Buy without a tap" switch
  autoFilled?: Record<number, number>; // ping id -> price auto-buy really paid
  bought: Record<number, Bought> | null; // real Polymarket buys of each approved ping (null: couldn't read)
}) {
  const count = new Map<string, number>();
  const nth = new Map<number, [number, number]>();
  for (const p of [...raw].reverse()) { // oldest first
    if (p.kind !== "trade" || p.side !== "BUY" || !p.tokenId) continue;
    const a = (count.get(p.tokenId) ?? 0) + 1, w = (count.get(`${p.wallets}|${p.tokenId}`) ?? 0) + 1;
    count.set(p.tokenId, a).set(`${p.wallets}|${p.tokenId}`, w);
    nth.set(p.id, [a, w]);
  }
  const pings: Seen[] = raw.map((p): Seen => {
    const l = p.tokenId ? live[p.tokenId] : undefined;
    const [a, w] = nth.get(p.id) ?? [1, 1];
    const key = `${p.wallets}|${p.tokenId}`;
    return {
      ...p, ...assess(p, l, nowS), now: l?.price ?? null, research: research[p.conditionId ?? p.url], researchOn, delayed: delayed[p.id] ?? {}, live: l, nth: a, nthWallet: w, nowS,
      holds: held[key] ?? (p.wallets && read.includes(p.wallets) ? null : undefined),
    };
  }).map((p) => ({ ...p, late: notNow(p) }));
  const router = useRouter();
  const [tab, setTab] = useState<Tab>("Waiting");
  useEffect(() => {
    // a full refresh re-sends every ping (~350 KB): only when a new one lands, or every REFRESH_MS for prices
    let last: number | null = null;
    const onBeat = (e: Event) => {
      const latest = (e as CustomEvent<number | null>).detail;
      if (last !== null && latest !== last) router.refresh();
      last = latest;
    };
    window.addEventListener("signals:latest", onBeat);
    const id = setInterval(() => someone() && router.refresh(), REFRESH_MS);
    return () => { clearInterval(id); window.removeEventListener("signals:latest", onBeat); };
  }, [router]);

  const trades = pings.filter((p) => p.kind !== "move"); // fast moves are off; older ones stay hidden
  const shown = trades.filter((p) => matches(p, tab));
  const queue = pings.filter((p) => p.status === "approved");
  const waiting = trades.filter((p) => matches(p, "Waiting")).length;

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <section className="grid gap-6 py-14 md:grid-cols-[1fr_auto] md:items-end">
        <div>
          <p className="eyebrow text-blue">Signed in as {name}</p>
          <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Signals</h1>
          <p className="display mt-4 max-w-xl text-xl text-blue">
            Trades from watched wallets. Your approvals are yours alone.
          </p>
          {!phone && (
            <p className="mt-4 text-sm text-muted">
              Phone pings are off for you. <Link className="text-blue underline" href="/signals/settings">Link Telegram</Link>.
            </p>
          )}
        </div>
        <div className="grid gap-3">
          {auto && <AutoBuySwitch auto={auto} />}
          <div className="bg-blue px-8 py-6 text-white">
            <p className="eyebrow text-white/70">Waiting for you</p>
            <p className="display text-6xl leading-none tabular">{waiting}</p>
          </div>
        </div>
      </section>

      {account}

      <Section id="pings" index="01" eyebrow="Watched wallets" title="Pings">
        <div role="tablist" className="mt-5 mb-4 flex flex-wrap gap-2">
          {TABS.map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={`rounded-full border px-4 py-1.5 text-sm whitespace-nowrap ${tab === t ? "border-ink bg-ink text-white" : "border-line hover:border-ink"}`}>
              {t} <span className="tabular opacity-60">{trades.filter((p) => matches(p, t)).length}</span>
            </button>
          ))}
        </div>
        {shown.length === 0 ? <Empty>Nothing here.</Empty> : shown.map((p) => <Row key={p.id} p={p} autoPrice={autoFilled[p.id]} stake={stake} />)}
      </Section>

      <Section id="queue" index="02" eyebrow="Approved by you" title="Your queue">
        <div className="bg-blue p-6 text-white sm:p-8">
          {queue.length === 0 ? (
            <p className="text-white/80">Nothing approved yet. Approve here to open the order on Polymarket, pre-filled with the outcome and amount; you click Buy. Approve on Telegram to auto-buy the same amount, ${stake} now.</p>
          ) : (
            queue.map((p) => (
              <div key={p.id} className="flex flex-wrap items-baseline gap-x-4 gap-y-1 border-b border-white/20 py-3 last:border-0">
                <span className="tabular text-sm text-white/70">{when(p.tradeTs)}</span>
                <a href={p.url} target="_blank" rel="noreferrer" className="flex-1 underline-offset-4 hover:underline">{p.headline}</a>
                <span className="eyebrow text-white/70">{queueStatus(p, bought)}</span>
              </div>
            ))
          )}
        </div>
      </Section>
    </div>
  );
}

/** What really happened to an approval, from the trading account's own Polymarket buys. */
function queueStatus(p: { id: number; done: boolean }, bought: Record<number, Bought> | null) {
  if (bought === null) return "Polymarket can't be read right now";
  const b = bought[p.id];
  if (!b) return p.done ? "Not bought on Polymarket" : "Waiting for your helper";
  const pnl = b.pnl === null ? "" : ` · ${b.pnl < 0 ? "−" : "+"}$${Math.abs(b.pnl).toFixed(2)} now`;
  return `Bought $${b.usd.toFixed(2)}${pnl}`;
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

function Row({ p, autoPrice, stake }: { p: Seen; autoPrice?: number; stake: number }) {
  const v = VERDICT[p.grade ?? ""] ?? VERDICT.neutral;
  const thin = p.grade === "thin";
  const grey = thin || !!p.late || !!p.hold;
  const [title, ...rest] = p.body.split("\n");
  return (
    <article className={`grid gap-3 border-b border-line py-5 md:grid-cols-[8rem_1fr_auto] ${grey ? "opacity-60" : ""}`}>
      <div className="tabular text-sm text-muted">{when(p.tradeTs)}</div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className={`eyebrow rounded-full px-2.5 py-1 ${v.cls}`}>{v.label}</span>
          {p.status && <span className="eyebrow text-muted">{p.status} · {p.decidedVia}</span>}
          {p.hold && <span className="eyebrow text-muted">{p.hold}</span>}
          {p.autoNote && p.autoNote !== p.hold && <span className="eyebrow text-muted">On arrival: {p.autoNote}</span>}
          {p.late && !thin && !p.hold && <span className="eyebrow text-muted">{p.late}</span>}
        </div>
        <a href={p.url} target="_blank" rel="noreferrer" className="display mt-2 block text-2xl leading-tight hover:text-blue">{p.headline}</a>
        <p className="mt-1 text-ink-2">{title}</p>
        {rest.length > 0 && <p className="mt-1 text-sm whitespace-pre-line text-muted">{rest.join("\n")}</p>}
        {(() => {
          const h = history(p);
          return h ? (
            <p className={`mt-2 text-sm ${h.s.avg >= 0 ? "text-blue" : "text-red"}`}>
              Pings like this ({h.what}): {h.s.avg >= 0 ? "+" : "−"}{Math.abs(Math.round(h.s.avg * 100))}¢ per $1 on average,{" "}
              {Math.round(h.s.win * 100)}% won ({h.s.n} pings, {track.period})
            </p>
          ) : null;
        })()}
        {context(p).length > 0 && <p className="mt-2 text-sm text-ink-2">{context(p).join(" · ")}</p>}
        <ResearchLine p={p} />
        {p.reasons.length > 0 && (
          <ul className="mt-2 space-y-0.5 text-sm">
            {p.reasons.map(([sign, text], i) => (
              <li key={i} className={sign === "+" ? "text-blue" : sign === "-" ? "text-red" : "text-muted"}>
                {sign || "·"} {text}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="flex flex-col items-start gap-4 md:items-end">
      {p.status === null && !grey && (
        <div className="flex items-start gap-2">
          <form action={decideAction.bind(null, p.id, "approved")}>
            {/* opens the order, pre-filled by the extension, in the same click (a later window.open would be blocked) */}
            <button className="rounded-full bg-blue px-5 py-2 text-sm font-medium text-white hover:bg-blue-deep"
              onClick={() => window.open(orderUrl(p.url, p.outcome, p.live, stake), "_blank", "noopener")}>Approve</button>
          </form>
          <form action={decideAction.bind(null, p.id, "skipped")}>
            <button className="rounded-full border border-line px-5 py-2 text-sm hover:border-ink">Skip</button>
          </form>
        </div>
      )}
      {p.entry !== null && p.now !== null && <IfBought p={p} autoPrice={autoPrice} />}
      </div>
    </article>
  );
}

/** What $1,000 would be worth now if bought at the ping, or 1, 5 or 15 minutes after it, and at the price auto-buy
 *  really paid when it bought this ping (a real fill: no 1¢ cost added). We never sell, so while the market is open
 *  "If it wins" shows what each entry pays at the end (a loss costs the whole stake); once resolved, "Final" is it. */
function IfBought({ p, autoPrice }: { p: Seen; autoPrice?: number }) {
  const rows: [string, number | undefined, boolean?][] = [
    ["At the ping", p.price ?? undefined],
    ...(autoPrice ? [["Auto-buy paid", autoPrice, true] as [string, number, boolean]] : []),
    ...DELAYS.map((m): [string, number | undefined] => [`+${m} min`, p.delayed[m]]),
  ];
  const over = !!p.live?.closed;
  return (
    <div className="w-full min-w-[13rem] border border-line bg-surface p-3 text-sm md:w-auto">
      <p className="eyebrow mb-2 text-muted">If you bought ${COPY_USD.toLocaleString()} and held</p>
      <table className="w-full tabular">
        <thead>
          <tr className="text-xs text-muted">
            <th className="text-left font-normal">Bought</th>
            <th className="pr-3 text-right font-normal">Price</th>
            <th className="text-right font-normal">{over ? "Final" : "Now"}</th>
            {!over && <th className="pl-3 text-right font-normal">If it wins</th>}
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, price, real]) => {
            const at = (worth: number) =>
              price === undefined ? null : copyPnl(real ? price - COST : price, worth, p.live?.fee ?? 0);
            const v = at(p.now!), win = at(1);
            return (
              <tr key={label}>
                <td className="py-0.5 pr-3 text-muted">{label}</td>
                <td className="py-0.5 pr-3 text-right text-muted">{price === undefined ? "" : cents(price)}</td>
                <td className={`py-0.5 text-right font-medium ${v === null ? "text-muted" : v >= 0 ? "text-blue" : "text-red"}`}>
                  {v === null ? "—" : money(v)}
                </td>
                {!over && <td className="py-0.5 pl-3 text-right text-muted">{win === null ? "—" : money(win)}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="mt-2 max-w-[18rem] text-xs text-muted">
        {over ? `Resolved: paid ${cents(p.now!)} a share` : `Still open, at ${cents(p.now!)} now; a loss costs the $${COPY_USD.toLocaleString()}`}, after 1¢ cost{p.live?.fee ? ` and a ${Math.round(p.live.fee * 100)}% taker fee` : ""}</p>
    </div>
  );
}

/** "Research: <take>" linking to the brief, or a button to research this market. */
function ResearchLine({ p }: { p: Seen }) {
  const r = p.research;
  if (r?.status === "working") return <p className="mt-2 text-sm text-muted">Research: looking into it…</p>;
  if (r?.status === "done") {
    const t = TAKE[r.take ?? "unclear"];
    return (
      <Link href={`/signals/research#r${r.id}`} className="mt-2 flex items-center gap-2 text-sm hover:text-blue">
        <span className={`eyebrow shrink-0 rounded-full px-2 py-0.5 ${t.cls}`}>Research</span>
        <span className="min-w-0 truncate">{r.line ?? t.label}</span>
      </Link>
    );
  }
  if (!p.researchOn) return null;
  return (
    <form action={researchAction.bind(null, p.id)} className="mt-2">
      <button className="text-sm text-blue underline-offset-4 hover:underline">
        {r?.status === "failed" ? "Research failed · try again" : "Research this"}
      </button>
    </form>
  );
}

/** Owners: the Settings page's "Buy without a tap" on the board, one press to flip it (same action, same cap). */
function AutoBuySwitch({ auto }: { auto: { on: boolean; cap: number; spent: number } }) {
  const [state, save, pending] = useActionState(autoBuyAction, { error: null, tries: 0 });
  return (
    <form action={save} className="flex items-center justify-between gap-4 border border-line px-4 py-3">
      <input type="hidden" name="cap" value={auto.cap} />
      {!auto.on && <input type="hidden" name="on" value="on" />}
      <div className="text-sm">
        <p className="font-medium">Buy without a tap</p>
        <p className={state.error ? "text-red" : "text-muted"}>
          {state.error ?? (auto.on ? `$${auto.spent.toFixed(0)} of $${auto.cap} today` : "Off: only Approve buys")}
        </p>
      </div>
      <button role="switch" aria-checked={auto.on} aria-label="Buy without a tap" disabled={pending}
        className={`relative h-7 w-12 shrink-0 rounded-full transition-colors disabled:opacity-60 ${auto.on ? "bg-blue" : "bg-line"}`}>
        <span className={`absolute top-1 left-1 h-5 w-5 rounded-full bg-white transition-transform ${auto.on ? "translate-x-5" : ""}`} />
      </button>
    </form>
  );
}
