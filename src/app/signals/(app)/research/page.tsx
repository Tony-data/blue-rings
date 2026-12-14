import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { listBriefs, researchReady, type Brief } from "@/lib/signals/research";
import { TAKE } from "@/lib/signals/research-take";
import { Refresh } from "./refresh";

export const maxDuration = 300;

export default function ResearchPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-6xl px-5 py-24 text-muted sm:px-8">Loading research…</p>}>
      <Research />
    </Suspense>
  );
}

const when = (s: number) => new Date(s * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

async function Research() {
  await requireUser();
  const ready = researchReady();
  const briefs = await listBriefs();
  const done = briefs.filter((b) => b.status === "done");
  const spent = done.reduce((s, b) => s + (b.cost ?? 0), 0);

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 sm:px-8">
      <Refresh working={briefs.some((b) => b.status === "working")} />
      <section className="py-14">
        <p className="eyebrow text-blue">One brief per market, reused for 6 hours</p>
        <h1 className="display mt-3 text-[clamp(2.75rem,6vw,5rem)] leading-none">Research</h1>
        <p className="mt-4 max-w-2xl text-ink-2">
          When an approvable buy comes in, Claude searches the web and writes what the market is, the latest news, what&apos;s
          moving the price and whether that&apos;s confirmed by credible outlets or traces back to one shaky source. It can&apos;t
          prove something is fake; it says what is and isn&apos;t confirmed.
        </p>
        {ready ? (
          done.length > 0 && (
            <p className="mt-3 text-sm text-muted">
              {done.length} briefs · ${spent.toFixed(2)} spent · about ${(spent / done.length).toFixed(2)} each
            </p>
          )
        ) : (
          <p className="mt-4 border border-line bg-white/60 p-4 text-ink-2">Research is waiting on the API key.</p>
        )}
      </section>
      <div className="border-t border-line">
        {briefs.length === 0 && <p className="py-8 text-muted">No briefs yet.</p>}
        {briefs.map((b) => <Card key={b.id} b={b} />)}
      </div>
    </div>
  );
}

function Card({ b }: { b: Brief }) {
  const t = b.take ? TAKE[b.take] : null;
  return (
    <article id={`r${b.id}`} className="scroll-mt-24 border-b border-line py-6">
      <div className="flex flex-wrap items-center gap-2 text-sm text-muted">
        <span className="tabular">{when(b.created)}</span>
        {b.status === "working" && <span className="eyebrow">Researching…</span>}
        {b.status === "failed" && <span className="eyebrow text-[#B3261E]">Failed</span>}
        {t && <span className={`eyebrow rounded-full px-2.5 py-1 ${t.cls}`}>{t.label}</span>}
      </div>
      <h2 className="display mt-2 text-2xl leading-tight">{b.title ?? b.market}</h2>
      {b.status === "failed" && <p className="mt-2 text-sm text-[#B3261E]">{b.error}</p>}
      {b.brief && <div className="mt-3 max-w-3xl space-y-2 text-ink-2">{sections(b.brief)}</div>}
      {b.sources.length > 0 && (
        <details className="mt-3 text-sm">
          <summary className="cursor-pointer text-muted">{b.sources.length} sources</summary>
          <ul className="mt-2 space-y-1">
            {b.sources.map((s) => (
              <li key={s.url}>
                <a href={s.url} target="_blank" rel="noreferrer" className="text-blue underline-offset-4 hover:underline">{s.title}</a>
              </li>
            ))}
          </ul>
        </details>
      )}
      {b.status === "done" && (
        <p className="mt-3 text-xs text-muted">{b.model} · ${(b.cost ?? 0).toFixed(3)}</p>
      )}
    </article>
  );
}

/** The brief's five sections, each with its heading in small caps. */
function sections(brief: string) {
  const parts = brief.split(/\n*(?=^(?:WHAT IT IS|LATEST NEWS|WHAT'S MOVING THE PRICE|RED FLAGS|TAKE):)/m);
  return parts.filter((s) => s.trim()).map((s, i) => {
    const m = s.match(/^([A-Z' ]+):\s*([\s\S]*)$/);
    return (
      <p key={i} className="whitespace-pre-line">
        {m ? <><span className="eyebrow mr-2 text-muted">{m[1]}</span>{m[2].trim()}</> : s.trim()}
      </p>
    );
  });
}
