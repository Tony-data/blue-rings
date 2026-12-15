/** The trading account's real P&L on the board: all-time, today (Sydney), and an hourly curve ending at the live value. */
import { livePoint, pnlHistory } from "@/lib/signals/account";

const money = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toFixed(2)}`;
const tone = (x: number) => (x >= 0 ? "text-blue" : "text-[#B3261E]");
const when = (t: number) =>
  new Date(t * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export async function AccountPnl() {
  const [live, { pts, dayStart }] = await Promise.all([livePoint(), pnlHistory()]);
  const now = live?.v ?? null;
  const line = live ? [...pts, live] : pts;
  return (
    <section className="py-10">
      <p className="eyebrow text-blue">00 / Trading account</p>
      <h2 className="display mt-2 mb-6 text-4xl leading-none sm:text-5xl">P&amp;L</h2>
      <div className="grid gap-px bg-line sm:grid-cols-2">
        <Tile label="All time" value={now === null ? "—" : money(now)} cls={now === null ? "" : tone(now)} />
        <Tile label="Today (Sydney)" value={now === null ? "—" : money(now - dayStart)} cls={now === null ? "" : tone(now - dayStart)} />
      </div>
      <p className="mt-2 text-sm text-muted">
        {now === null ? "Polymarket can't be read right now." : "Live from Polymarket, fees included. Open bets at today's prices."}
      </p>
      <Curve pts={line} />
    </section>
  );
}

function Tile({ label, value, cls }: { label: string; value: string; cls: string }) {
  return (
    <div className="bg-paper p-5">
      <p className="eyebrow text-muted">{label}</p>
      <p className={`display mt-2 text-4xl leading-none tabular ${cls}`}>{value}</p>
    </div>
  );
}

/** One line in the site's blue, a zero line, a tooltip on each point. */
function Curve({ pts }: { pts: { t: number; v: number }[] }) {
  if (pts.length < 2) return <p className="py-6 text-muted">The curve fills in with a point every hour.</p>;
  const W = 1000, H = 180, P = 8;
  const t0 = pts[0].t, t1 = pts.at(-1)!.t, lo = Math.min(0, ...pts.map((p) => p.v)), hi = Math.max(0, ...pts.map((p) => p.v));
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v: number) => P + ((hi - v) / (hi - lo || 1)) * (H - 2 * P);
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="mt-6 h-44 w-full" role="img" aria-label="Trading account P&L over time">
      <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} stroke="currentColor" className="text-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
      <polyline fill="none" stroke="currentColor" className="text-blue" strokeWidth={2} strokeLinejoin="round"
        points={pts.map((p) => `${x(p.t)},${y(p.v)}`).join(" ")} vectorEffect="non-scaling-stroke" />
      {pts.map((p, i) => (
        <circle key={i} cx={x(p.t)} cy={y(p.v)} r={10} fill="transparent">
          <title>{`${when(p.t)}: ${money(p.v)}`}</title>
        </circle>
      ))}
    </svg>
  );
}
