/** The trading account's real P&L on the board: all-time, today (Sydney), and an hourly curve ending at the live value. */
import { closedBets, lastError, livePoint, openBets, openOrders, pnlHistory } from "@/lib/signals/account";

const money = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toFixed(2)}`;
const tone = (x: number) => (x >= 0 ? "text-green" : "text-red");
/** Green for profit, red for loss; the bigger the % the more vivid (full at 25%). Lightness comes from --heat-l (lighter in dark mode) so it reads on either. */
const heat = (pct: number) => {
  const k = Math.min(Math.abs(pct) / 25, 1);
  return { color: `hsl(${pct >= 0 ? 142 : 0} ${Math.round(20 + 70 * k)}% calc(var(--heat-l) - ${Math.round(6 * k)}%))` };
};
const when = (t: number) =>
  new Date(t * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export async function AccountPnl() {
  const [live, { pts, dayStart }, bets, resting, closed] = await Promise.all([livePoint(), pnlHistory(), openBets(), openOrders(), closedBets()]);
  const now = live?.v ?? null;
  const line = live ? [...pts, live] : pts;
  return (
    <section className="py-10">
      <p className="eyebrow text-blue">00 / Trading account</p>
      <h2 className="display mt-2 mb-6 text-4xl leading-none sm:text-5xl">P&amp;L</h2>
      <div className="grid gap-px bg-line sm:grid-cols-2">
        <Tile label="All time" value={now === null ? "—" : money(now)} cls={now === null ? "" : tone(now)} />
        <Tile label="Today (Sydney)" value={now === null ? "—" : money(now - dayStart)} cls={now === null ? "" : tone(now - dayStart)}
          note={`vs ${money(dayStart)} at midnight`} />
      </div>
      <p className="mt-2 text-sm text-muted">
        {now === null ? `Polymarket can't be read right now${lastError ? ` (${lastError})` : ""}.` : "Live from Polymarket, fees included. Open bets at today's prices."}
      </p>
      <Curve pts={line} />
      <h3 className="eyebrow mt-8 text-muted">Open bets{bets ? ` · ${bets.length}` : ""}</h3>
      {bets === null ? <p className="mt-2 text-muted">Polymarket can&apos;t be read right now.</p>
        : !bets.length ? <p className="mt-2 text-muted">None open.</p> : (
        <div className="mt-2 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm tabular">
            <thead className="text-left text-muted">
              <tr><th className="py-2 pr-3 font-normal">Bet</th><th className="pr-3 text-right font-normal">Shares</th>
                <th className="pr-3 text-right font-normal">Bought at</th><th className="pr-3 text-right font-normal">Now</th>
                <th className="pr-3 text-right font-normal">Worth</th><th className="text-right font-normal">P&amp;L</th></tr>
            </thead>
            <tbody>
              {bets.map((b) => (
                <tr key={b.token_id} className="border-t border-line">
                  <td className="py-2 pr-3"><a className="hover:underline" href={b.url} target="_blank" rel="noreferrer">
                    <b>{b.outcome}</b> · {b.title}</a>
                    <span className="block text-xs text-muted">{b.wallet ? `Copied ${b.wallet}` : "Bought by hand"}</span></td>
                  <td className="pr-3 text-right">{b.current_size.toFixed(1)}</td>
                  <td className="pr-3 text-right">{(b.avg_price * 100).toFixed(1)}¢</td>
                  <td className="pr-3 text-right">{(b.current_price * 100).toFixed(1)}¢</td>
                  <td className="pr-3 text-right">${b.current_value.toFixed(2)}</td>
                  <td className="text-right font-medium" style={heat(b.total_cost_usdc ? (b.pnl / b.total_cost_usdc) * 100 : b.pnl >= 0 ? 1 : -1)}>
                    {money(b.pnl)}{b.total_cost_usdc ? ` (${b.pnl >= 0 ? "+" : "−"}${Math.abs((b.pnl / b.total_cost_usdc) * 100).toFixed(1)}%)` : null}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <History bets={closed} />
      <h3 className="eyebrow mt-8 text-muted">Open orders{resting.at ? ` · read ${when(resting.at)}` : ""}</h3>
      {resting.queued.map((q, i) => (
        <p key={`q${i}`} className="mt-2 text-sm">Buying now: <b>{q.outcome}</b> · {q.title} <span className="text-muted">(approved {when(q.since)})</span></p>
      ))}
      {resting.at === null ? (
        <p className="mt-2 text-sm text-muted">Waiting for the buying computer to report them (it reads them once a minute with the account&apos;s key).</p>
      ) : !resting.orders.length ? (
        !resting.queued.length && <p className="mt-2 text-sm text-muted">None: nothing is waiting to fill.</p>
      ) : resting.orders.map((o) => (
        <p key={o.id ?? o.token_id} className="mt-2 text-sm">
          <b>{o.side === "SELL" ? "Sell" : "Buy"} {o.outcome}</b> at {(o.price * 100).toFixed(1)}¢ ·{" "}
          {o.url ? <a className="hover:underline" href={o.url} target="_blank" rel="noreferrer">{o.title ?? "market"}</a> : (o.title ?? o.token_id.slice(0, 10))}
          <span className="text-muted"> · {(o.size - o.matched).toFixed(1)} of {o.size.toFixed(1)} shares left (${((o.size - o.matched) * o.price).toFixed(2)})</span>
        </p>
      ))}
    </section>
  );
}

const pct = (pnl: number, cost: number) => (cost ? (pnl / cost) * 100 : pnl >= 0 ? 1 : -1);
const day = (t: number) => new Date(t * 1000).toLocaleDateString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short" });

/** Closed bets (sold or settled), newest first, with a won/lost tally: the account's betting history. */
function History({ bets }: { bets: Awaited<ReturnType<typeof closedBets>> }) {
  if (bets === null) return null; // the open-bets table already says Polymarket can't be read
  const won = bets.filter((b) => b.pnl > 0).length, total = bets.reduce((s, b) => s + b.pnl, 0);
  return (
    <>
      <h3 className="eyebrow mt-8 text-muted">Closed bets{bets.length ? ` · ${bets.length}` : ""}</h3>
      {!bets.length ? <p className="mt-2 text-muted">None closed yet.</p> : (
        <>
          <p className="mt-2 text-sm text-muted tabular">
            {won} won, {bets.length - won} lost · <span className={tone(total)}>{money(total)}</span> after fees
          </p>
          <div className="mt-2 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm tabular">
              <thead className="text-left text-muted">
                <tr><th className="py-2 pr-3 font-normal">Bet</th><th className="pr-3 text-right font-normal">Closed</th>
                  <th className="pr-3 text-right font-normal">Shares</th><th className="pr-3 text-right font-normal">Cost</th>
                  <th className="pr-3 text-right font-normal">Paid out</th><th className="text-right font-normal">P&amp;L</th></tr>
              </thead>
              <tbody>
                {bets.map((b) => (
                  <tr key={b.token_id} className="border-t border-line">
                    <td className="py-2 pr-3"><a className="hover:underline" href={b.url} target="_blank" rel="noreferrer">
                      <b>{b.outcome}</b> · {b.title}</a>
                    <span className="block text-xs text-muted">{b.wallet ? `Copied ${b.wallet}` : "Bought by hand"}</span></td>
                    <td className="pr-3 text-right">{b.closed ? day(b.closed) : "—"}</td>
                    <td className="pr-3 text-right">{b.shares.toFixed(1)}</td>
                    <td className="pr-3 text-right">${b.cost.toFixed(2)}</td>
                    <td className="pr-3 text-right">${b.paid.toFixed(2)}</td>
                    <td className="text-right font-medium" style={heat(pct(b.pnl, b.cost))}>
                      {money(b.pnl)} ({b.pnl >= 0 ? "+" : "−"}{Math.abs(pct(b.pnl, b.cost)).toFixed(1)}%)</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

function Tile({ label, value, cls, note }: { label: string; value: string; cls: string; note?: string }) {
  return (
    <div className="bg-paper p-5">
      <p className="eyebrow text-muted">{label}</p>
      <p className={`display mt-2 text-4xl leading-none tabular ${cls}`}>{value}</p>
      {note && <p className="mt-2 text-sm text-muted tabular">{note}</p>}
    </div>
  );
}

/** SVG path through the points as a smooth monotone curve (d3's curveMonotoneX): no overshoot, so flat hours stay flat
 *  and the line never dips below a value the account actually had. */
function smooth(p: [number, number][]) {
  const n = p.length, d = p.slice(1).map((q, i) => (q[1] - p[i][1]) / (q[0] - p[i][0] || 1));
  const m = p.map((_, i) => {
    if (i === 0) return d[0];
    if (i === n - 1) return d[n - 2];
    const h0 = p[i][0] - p[i - 1][0], h1 = p[i + 1][0] - p[i][0], s = (d[i - 1] * h1 + d[i] * h0) / (h0 + h1 || 1);
    return (Math.sign(d[i - 1]) + Math.sign(d[i])) * Math.min(Math.abs(d[i - 1]), Math.abs(d[i]), 0.5 * Math.abs(s));
  });
  let out = `M${p[0][0]},${p[0][1]}`;
  for (let i = 0; i < n - 1; i++) {
    const h = (p[i + 1][0] - p[i][0]) / 3;
    out += ` C${p[i][0] + h},${p[i][1] + m[i] * h} ${p[i + 1][0] - h},${p[i + 1][1] - m[i + 1] * h} ${p[i + 1][0]},${p[i + 1][1]}`;
  }
  return out;
}

/** A smooth blue line over a fill that fades to nothing, a faint zero line, a dot on the live value, a tooltip on each point. */
function Curve({ pts }: { pts: { t: number; v: number }[] }) {
  if (pts.length < 2) return <p className="py-6 text-muted">The curve fills in with a point every hour.</p>;
  const W = 1000, H = 180, P = 8;
  const t0 = pts[0].t, t1 = pts.at(-1)!.t, lo = Math.min(0, ...pts.map((p) => p.v)), hi = Math.max(0, ...pts.map((p) => p.v));
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v: number) => P + ((hi - v) / (hi - lo || 1)) * (H - 2 * P);
  const xy = pts.map((p): [number, number] => [x(p.t), y(p.v)]);
  const line = smooth(xy), [ex, ey] = xy.at(-1)!;
  return (
    <div className="relative mt-6 h-44 w-full">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full" role="img" aria-label="Trading account P&L over time">
        <defs>
          <linearGradient id="pnl-fill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="var(--blue)" stopOpacity={0.28} />
            <stop offset="1" stopColor="var(--blue)" stopOpacity={0} />
          </linearGradient>
        </defs>
        <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-line" strokeWidth={1}
          strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        <path d={`${line} L${ex},${H} L${xy[0][0]},${H} Z`} fill="url(#pnl-fill)" />
        <path d={line} fill="none" stroke="var(--blue)" strokeWidth={2.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        {pts.map((p, i) => (
          <rect key={i} x={xy[i][0] - 10} y={0} width={20} height={H} fill="transparent">
            <title>{`${when(p.t)}: ${money(p.v)}`}</title>
          </rect>
        ))}
      </svg>
      {/* the live dot in HTML: inside the stretched SVG it would be drawn as an oval */}
      <span className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue ring-4 ring-blue/20"
        style={{ left: `${(ex / W) * 100}%`, top: `${(ey / H) * 100}%` }} />
    </div>
  );
}
