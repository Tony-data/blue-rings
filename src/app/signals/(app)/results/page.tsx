import { delayedPrices } from "@/lib/signals/delayed";
import Link from "next/link";
import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { getSetting } from "@/lib/signals/db";
import { pingsFor, type Ping } from "@/lib/signals/pings";
import { copyPnl, DELAYS, livePrices, type Live } from "@/lib/signals/prices";
import { curve, groupBy, paperPings, positions, quantile, SIZE, type Group } from "@/lib/signals/results";

export default function ResultsPage({ searchParams }: PageProps<"/signals/results">) {
  return (
    <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-24 text-muted sm:px-8">Loading results…</p>}>
      <Results searchParams={searchParams} />
    </Suspense>
  );
}

const money = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(Math.round(x)).toLocaleString()}`;
const usd = (x: number) => `$${Math.round(x).toLocaleString()}`;
const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : "—");
/** A return as a signed % of the money it's on, e.g. "+3.8%": works for any bet size. */
const ret = (pnl: number, on: number) => (on ? `${pnl < 0 ? "−" : "+"}${Math.abs((100 * pnl) / on).toFixed(1)}%` : "—");
const day = (s: number) => new Date(s * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
const tone = (x: number) => (x >= 0 ? "text-blue" : "text-red");

async function Results({ searchParams }: { searchParams: PageProps<"/signals/results">["searchParams"] }) {
  const at: 5 | 15 = (await searchParams).at === "15" ? 15 : 5; // minutes after the ping we'd really buy
  const user = await requireUser();
  const pings = await pingsFor(user.id, 5000, true); // lean: no long text
  const buys = pings.filter((p) => p.kind === "trade" && p.side === "BUY" && p.tokenId && p.price !== null);
  const { prices: live, asOf } = await livePrices(buys.map((p) => p.tokenId!));
  const paper = paperPings(pings);
  const delayed = await delayedPrices([...buys].sort((a, b) => b.tradeTs - a.tradeTs), asOf);
  const pos = positions(paper, live, (p) => delayed[p.id]?.[at]);
  const c = curve(pos, asOf);
  const uncounted = paper.length - pos.length;
  const settled = pos.filter((x) => x.closed), settledPnl = settled.reduce((s, x) => s + x.pnl, 0);
  const beat = await getSetting("heartbeat");
  const since = pings.length ? Math.min(...pings.map((p) => p.tradeTs)) : asOf;

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <section className="py-14">
        <p className="eyebrow text-blue">Forward results since {day(since)}, no hindsight</p>
        <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Results</h1>
        <p className="display mt-4 max-w-2xl text-xl text-blue">
          If we had taken every ping today&apos;s rules let us approve: ${SIZE.toLocaleString()} each, bought {at} minutes
          after the ping at the real price then, +1¢ cost and Polymarket&apos;s taker fee. Returns are a % of what you bet, so they hold for any bet
          size; $ figures are at ${SIZE.toLocaleString()} a bet.
        </p>
        <div className="mt-6 flex gap-2">
          {([5, 15] as const).map((m) => (
            <Link key={m} href={`/signals/results?at=${m}`}
              className={`rounded-full border px-4 py-1.5 text-sm ${at === m ? "border-ink bg-ink text-white" : "border-line hover:border-ink"}`}>
              Bought {m} min after
            </Link>
          ))}
        </div>
      </section>

      <Section index="01" title="Paper portfolio">
        <div className="grid gap-px bg-line lg:grid-cols-5">
          <Tile label="Return per bet" value={ret(c.pts.at(-1)!.v, pos.length * SIZE)} cls={tone(c.pts.at(-1)!.v)}
            note={`average of ${pos.length} bets · ${money(c.pts.at(-1)!.v)} at $${SIZE.toLocaleString()} a bet`} />
          <Tile label="Settled bets only" value={ret(settledPnl, settled.length * SIZE)} cls={tone(settledPnl)}
            note={settled.length ? `${settled.length} finished bets · ${money(settledPnl)} at $${SIZE.toLocaleString()} a bet` : "none finished yet"} />
          <Tile label="Return on money needed" value={ret(c.pts.at(-1)!.v, c.peakCapital)} cls={tone(c.pts.at(-1)!.v)}
            note={`needed: ${c.peakCapital / SIZE} bets' worth at once (${usd(c.peakCapital)} at $${SIZE.toLocaleString()} a bet)`} />
          <Tile label="Worst drawdown" value={ret(c.drawdown, c.peakCapital)} cls={tone(c.drawdown)}
            note={c.drawdown ? `of the money needed · bottom ${day(c.drawdownAt)} · ${money(c.drawdown)} at $${SIZE.toLocaleString()}` : "none yet"} />
          <Tile label="Tied up now" value={`${c.openCapital / SIZE} bets`} note={`${usd(c.openCapital)} at $${SIZE.toLocaleString()} a bet`} />
        </div>
        <Equity pts={c.pts} />
        <p className="mt-2 text-xs text-muted">
          Settled bets count on the day their market closed; the last point adds open bets at today&apos;s price.
          {uncounted > 0 && ` ${uncounted} pings aren't counted yet (under ${at + 5} minutes old, or no price ${at} minutes after).`} Held
          pings (repeat adds, 10¢ or less, crypto/sports, ending 30+ days out, too thin) aren&apos;t taken. Pings auto-buy
          skips (90¢+) are counted, since Approve still buys them: see By wallet and By price.
        </p>
      </Section>

      <Section index="02" title="By wallet">
        <Groups rows={groupBy(pos, (x) => x.wallet)} first="Wallet" />
        <Decay paper={paper} delayed={delayed} live={live} />
      </Section>

      <Section index="03" title="By price">
        <Groups rows={groupBy(pos, (x) => x.band)} first="Price at ping" />
      </Section>

      <Section index="04" title="Your decisions">
        <Decisions pings={buys} live={live} entry={(p) => delayed[p.id]?.[at]} at={at} />
      </Section>

      <Section index="05" title="Ping speed">
        <Speed pings={pings} nowS={asOf} beat={beat} />
      </Section>
    </div>
  );
}

function Section({ index, title, children }: { index: string; title: string; children: React.ReactNode }) {
  return (
    <section className="py-10">
      <p className="eyebrow text-blue">{index}</p>
      <h2 className="display mt-2 mb-6 text-4xl leading-none sm:text-5xl">{title}</h2>
      {children}
    </section>
  );
}

function Tile({ label, value, note, cls = "" }: { label: string; value: string; note?: string; cls?: string }) {
  return (
    <div className="bg-paper p-5">
      <p className="eyebrow text-muted">{label}</p>
      <p className={`display mt-2 text-4xl leading-none tabular ${cls}`}>{value}</p>
      {note && <p className="mt-2 text-sm text-muted">{note}</p>}
    </div>
  );
}

/** One line, the site's blue; a zero line; native tooltips on each point. */
function Equity({ pts }: { pts: { t: number; v: number }[] }) {
  if (pts.length < 3) return <p className="py-6 text-muted">The line starts once the first bets settle.</p>;
  const W = 1000, H = 220, P = 8;
  const t0 = pts[0].t, t1 = pts.at(-1)!.t, lo = Math.min(0, ...pts.map((p) => p.v)), hi = Math.max(0, ...pts.map((p) => p.v));
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v: number) => P + ((hi - v) / (hi - lo || 1)) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="mt-6 h-56 w-full" role="img" aria-label="Paper portfolio P&L over time">
      <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-line" strokeWidth={1} />
      <polyline fill="none" stroke="currentColor" className="text-blue" strokeWidth={2} strokeLinejoin="round"
        points={pts.map((p) => `${x(p.t)},${y(p.v)}`).join(" ")} vectorEffect="non-scaling-stroke" />
      {pts.map((p, i) => (
        <circle key={i} cx={x(p.t)} cy={y(p.v)} r={10} fill="transparent">
          <title>{`${day(p.t)}: ${money(p.v)} at $${SIZE.toLocaleString()} a bet`}</title>
        </circle>
      ))}
    </svg>
  );
}

function Groups({ rows, first }: { rows: Group[]; first: string }) {
  if (!rows.length) return <p className="py-6 text-muted">No bets yet.</p>;
  return (
    <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-sm tabular">
      <thead className="eyebrow text-left text-muted">
        <tr className="border-b border-line">
          <th className="py-2 pr-3">{first}</th><th className="py-2 pr-3 text-right">Bets</th>
          <th className="py-2 pr-3 text-right">Won</th><th className="py-2 pr-3 text-right">Open</th>
          <th className="py-2 pr-3 text-right">Return per bet</th><th className="py-2 text-right">At ${SIZE.toLocaleString()} a bet</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((g) => (
          <tr key={g.key} className="border-b border-line">
            <td className="py-2 pr-3">{g.key}</td>
            <td className="py-2 pr-3 text-right">{g.n}</td>
            <td className="py-2 pr-3 text-right">{g.resolved ? `${pct(g.wins, g.resolved)} of ${g.resolved}` : "—"}</td>
            <td className="py-2 pr-3 text-right">{g.open}</td>
            <td className={`py-2 pr-3 text-right font-medium ${tone(g.pnl)}`}>{ret(g.pnl, g.n * SIZE)}</td>
            <td className={`py-2 text-right text-muted`}>{money(g.pnl)}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
}

/** How fast each wallet's edge fades: average result of $1,000 bought 1, 5 or 15 minutes after the ping. */
function Decay({ paper, delayed, live }: { paper: Ping[]; delayed: Record<number, Partial<Record<number, number>>>; live: Record<string, Live> }) {
  const by = new Map<string, number[][]>();
  for (const p of paper) {
    const d = delayed[p.id], l = live[p.tokenId!];
    if (!d || !l || DELAYS.some((m) => d[m] === undefined)) continue;
    const row = DELAYS.map((m) => copyPnl(d[m]!, l.price, l.fee));
    by.set(p.wallets ?? "?", [...(by.get(p.wallets ?? "?") ?? []), row]);
  }
  if (!by.size) return null;
  return (
    <>
      <h3 className="eyebrow mt-10 mb-2 text-muted">How fast the edge fades (average return per bet, worth now)</h3>
      <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-sm tabular">
        <thead className="eyebrow text-left text-muted">
          <tr className="border-b border-line">
            <th className="py-2 pr-3">Wallet</th><th className="py-2 pr-3 text-right">Bets</th>
            {DELAYS.map((m) => <th key={m} className="py-2 pr-3 text-right">+{m} min</th>)}
          </tr>
        </thead>
        <tbody>
          {[...by].map(([w, rows]) => (
            <tr key={w} className="border-b border-line">
              <td className="py-2 pr-3">{w}</td>
              <td className="py-2 pr-3 text-right">{rows.length}</td>
              {rows[0].map((_, i) => {
                const avg = rows.reduce((s, r) => s + r[i], 0) / rows.length;
                return <td key={i} className={`py-2 pr-3 text-right ${tone(avg)}`}>{ret(avg, SIZE)}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table></div>
    </>
  );
}

/** What your approvals made vs what your skips (and pings you never answered) would have made, bought `at` min late. */
function Decisions({ pings, live, entry, at }: {
  pings: Ping[]; live: Record<string, Live>; entry: (p: Ping) => number | undefined; at: number;
}) {
  const sum = (f: (p: Ping) => boolean) => {
    const xs = pings.filter((p) => f(p) && live[p.tokenId!] && entry(p) !== undefined);
    return { n: xs.length, pnl: xs.reduce((s, p) => s + copyPnl(entry(p)!, live[p.tokenId!].price, live[p.tokenId!].fee), 0) };
  };
  const rows: [string, { n: number; pnl: number }][] = [
    ["You approved", sum((p) => p.status === "approved")],
    ["You skipped (would have made)", sum((p) => p.status === "skipped")],
    ["Approvable, never answered", sum((p) => p.status === null && !p.hold && p.grade !== "thin")],
  ];
  return (
    <div className="grid gap-px bg-line sm:grid-cols-3">
      {rows.map(([label, r]) => (
        <Tile key={label} label={label} value={ret(r.pnl, r.n * SIZE)} cls={tone(r.pnl)}
          note={`average of ${r.n} pings, bought ${at} min after +1¢ · ${money(r.pnl)} at $${SIZE.toLocaleString()} each`} />
      ))}
    </div>
  );
}

/** From the wallet's trade to the website getting the ping, over the last 7 days, and the watcher's last check-in. */
function Speed({ pings, nowS, beat }: { pings: Ping[]; nowS: number; beat: string | null }) {
  // ponytail: over 6h means a backfill after a restart, not a slow ping
  const lags = pings.filter((p) => p.received && nowS - p.tradeTs < 7 * 86400).map((p) => p.received - p.tradeTs).filter((s) => s >= 0 && s < 6 * 3600);
  const med = quantile(lags, 0.5), p90 = quantile(lags, 0.9);
  const at = beat ? (JSON.parse(beat) as { at: number }).at : null;
  const s = (x: number | null) => (x === null ? "—" : x < 120 ? `${Math.round(x)}s` : `${Math.round(x / 60)} min`);
  return (
    <div className="grid gap-px bg-line sm:grid-cols-3">
      <Tile label="Typical ping delay" value={s(med)} note={`median of ${lags.length} pings, last 7 days`} />
      <Tile label="Slow pings (1 in 10)" value={s(p90)} note="90th percentile" />
      <Tile label="Watcher last checked in" value={at ? `${s(nowS - at)} ago` : "never"} note="it checks in every half hour, and with every ping" />
    </div>
  );
}
