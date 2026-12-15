"use client";

import { useState } from "react";

type Pt = { t: number; v: number };
const RANGES = [["1D", 86400], ["1W", 7 * 86400], ["1M", 30 * 86400], ["ALL", Infinity]] as const;
const money = (x: number) => `${x < 0 ? "−" : "+"}$${Math.abs(x).toFixed(2)}`;
const when = (t: number) =>
  new Date(t * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** SVG path through the points as a smooth monotone curve (d3's curveMonotoneX): no overshoot, so flat hours stay flat
 *  and the line never passes a value the account didn't have. */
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

/** The account's P&L: a smooth line over a fading fill, range buttons, and a dot with the value and time under the
 *  pointer (mouse or finger). */
export function PnlCurve({ pts: all }: { pts: Pt[] }) {
  const [range, setRange] = useState<(typeof RANGES)[number][0]>("ALL");
  const [hover, setHover] = useState<number | null>(null);
  if (all.length < 2) return <p className="py-6 text-muted">The curve fills in with a point every hour.</p>;

  const end = all.at(-1)!.t, span = RANGES.find((r) => r[0] === range)![1], from = end - span;
  // the range's points, starting from the value the account had when the range began
  const before = all.filter((p) => p.t <= from).at(-1);
  const pts = [...(before ? [{ t: from, v: before.v }] : []), ...all.filter((p) => p.t > from)];
  const W = 1000, H = 180, P = 8;
  const t0 = pts[0].t, t1 = pts.at(-1)!.t, vs = pts.map((p) => p.v), lo = Math.min(0, ...vs), hi = Math.max(0, ...vs);
  const x = (t: number) => P + ((t - t0) / (t1 - t0 || 1)) * (W - 2 * P);
  const y = (v: number) => P + ((hi - v) / (hi - lo || 1)) * (H - 2 * P);
  const xy = pts.map((p): [number, number] => [x(p.t), y(p.v)]);
  const line = smooth(xy.length > 1 ? xy : [xy[0], xy[0]]);
  const i = hover ?? pts.length - 1, [hx, hy] = xy[i], shown = pts[i], change = pts.at(-1)!.v - pts[0].v;

  const pick = (e: React.PointerEvent<HTMLDivElement>) => {
    const r = e.currentTarget.getBoundingClientRect(), tx = t0 + (((e.clientX - r.left) / r.width) * W - P) / (W - 2 * P) * (t1 - t0);
    let best = 0;
    pts.forEach((p, j) => { if (Math.abs(p.t - tx) < Math.abs(pts[best].t - tx)) best = j; });
    setHover(best);
  };

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="tabular">
          <p className={`display text-3xl leading-none ${shown.v >= 0 ? "text-green" : "text-red"}`}>{money(shown.v)}</p>
          <p className="mt-1 text-sm text-muted">
            {hover === null ? `${money(change)} ${range === "ALL" ? `since ${when(pts[0].t)}` : `over ${range}`}` : when(shown.t)}
          </p>
        </div>
        <div role="tablist" aria-label="Time range" className="flex gap-1">
          {RANGES.map(([r]) => (
            <button key={r} role="tab" aria-selected={range === r} onClick={() => { setRange(r); setHover(null); }}
              className={`rounded-full px-3 py-1 text-sm font-medium ${range === r ? "bg-blue/15 text-blue" : "text-muted hover:text-ink"}`}>
              {r}
            </button>
          ))}
        </div>
      </div>
      <div className="relative mt-3 h-44 w-full touch-none select-none" onPointerMove={pick} onPointerDown={pick}
        onPointerLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="h-full w-full" role="img"
          aria-label={`Trading account P&L, ${range}: ${money(pts.at(-1)!.v)} now`}>
          <defs>
            <linearGradient id="pnl-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0" stopColor="var(--blue)" stopOpacity={0.28} />
              <stop offset="1" stopColor="var(--blue)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <line x1={P} x2={W - P} y1={y(0)} y2={y(0)} stroke="var(--line)" strokeWidth={1} strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
          <path d={`${line} L${xy.at(-1)![0]},${H} L${xy[0][0]},${H} Z`} fill="url(#pnl-fill)" />
          <path d={line} fill="none" stroke="var(--blue)" strokeWidth={2.5} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
          {hover !== null && <line x1={hx} x2={hx} y1={0} y2={H} stroke="var(--muted)" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
        </svg>
        {/* the dot in HTML: inside the stretched SVG it would be drawn as an oval */}
        <span className="pointer-events-none absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue ring-4 ring-blue/20"
          style={{ left: `${(hx / W) * 100}%`, top: `${(hy / H) * 100}%` }} />
      </div>
    </div>
  );
}
