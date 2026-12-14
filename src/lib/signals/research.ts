/**
 * Research briefs: when a ping comes in, Claude looks the market up on the web and writes a short brief, so we catch
 * what the price can't show (e.g. news that traces back to one unverified or AI-made "leak").
 * One brief per market: a brief under 6 hours old is reused. Needs ANTHROPIC_API_KEY; without it nothing runs.
 */
import Anthropic from "@anthropic-ai/sdk";
import type { BetaContentBlock, BetaMessage, BetaMessageParam } from "@anthropic-ai/sdk/resources/beta/messages";
import { db } from "./db";
import { pingById, type Ping } from "./pings";

const MODEL = "claude-sonnet-5-5";
const MAX_SEARCHES = 5;
const MAX_TOKENS = 6000; // thinking + the brief
const REUSE_HOURS = 6;
const STALE_MINUTES = 10; // a run still "working" after this long is treated as failed
// Claude Sonnet 5.5, dollars per million tokens; web search is $10 per 1,000 searches
const PRICE = { input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5, search: 0.01 };

export type Take = "backs" | "against" | "unclear";
export type Source = { url: string; title: string };
export type Brief = {
  id: number;
  market: string;
  pingId: number;
  title: string | null;
  status: "working" | "done" | "failed";
  take: Take | null;
  takeLine: string | null;
  brief: string | null;
  sources: Source[];
  model: string | null;
  cost: number | null;
  error: string | null;
  created: number; // seconds
};

export function researchReady(): boolean {
  return !!process.env.ANTHROPIC_API_KEY;
}

type Row = Record<string, unknown>;

function toBrief(r: Row): Brief {
  const stale = r.status === "working" && Date.now() - new Date(r.created as string).getTime() > STALE_MINUTES * 60_000;
  return {
    id: r.id as number,
    market: r.market as string,
    pingId: r.ping_id as number,
    title: (r.title as string | null) ?? null,
    status: stale ? "failed" : (r.status as Brief["status"]),
    take: (r.take as Take | null) ?? null,
    takeLine: (r.take_line as string | null) ?? null,
    brief: (r.brief as string | null) ?? null,
    sources: (r.sources as Source[] | null) ?? [],
    model: (r.model as string | null) ?? null,
    cost: r.cost === null || r.cost === undefined ? null : Number(r.cost),
    error: stale ? "Took too long; try again." : ((r.error as string | null) ?? null),
    created: new Date(r.created as string).getTime() / 1000,
  };
}

/** The market a ping belongs to: its condition id, or its link when there is none. */
export function marketOf(p: Pick<Ping, "conditionId" | "url">): string {
  return p.conditionId ?? p.url;
}

/** Pings that are researched automatically: buys that can be approved. */
export function autoResearch(p: Pick<Ping, "kind" | "side" | "hold">): boolean {
  return p.kind === "trade" && p.side === "BUY" && !p.hold;
}

export async function listBriefs(limit = 100): Promise<Brief[]> {
  const sql = await db();
  const rows = (await sql`select * from sig_research order by created desc limit ${limit}`) as Row[];
  return rows.map(toBrief);
}

/** The newest brief for each of these markets. */
export async function latestBriefs(markets: string[]): Promise<Record<string, Brief>> {
  if (!markets.length) return {};
  const sql = await db();
  const rows = (await sql`
    select distinct on (market) * from sig_research where market = any(${markets})
    order by market, created desc`) as Row[];
  return Object.fromEntries(rows.map((r) => [r.market as string, toBrief(r)]));
}

/**
 * Researches the market of this ping, unless it has a brief under 6 hours old or one is being written.
 * `again`: also redo a market whose last brief failed. Never throws; failures are stored on the row.
 */
export async function researchPing(pingId: number, again = false): Promise<void> {
  if (!researchReady()) return;
  const p = await pingById(pingId);
  if (!p) return;
  const market = marketOf(p);
  const sql = await db();
  const claimed = (await sql`
    insert into sig_research (market, ping_id, title, status)
    select ${market}, ${p.id}, ${p.title}, 'working'
    where not exists (
      select 1 from sig_research where market = ${market} and (
        (status = 'done' and created > now() - make_interval(hours => ${REUSE_HOURS}))
        or (status = 'working' and created > now() - make_interval(mins => ${STALE_MINUTES}))
        or (status = 'failed' and not ${again} and created > now() - make_interval(hours => ${REUSE_HOURS}))))
    returning id`) as { id: number }[];
  const id = claimed[0]?.id;
  if (!id) return;

  const started = Date.now();
  try {
    const r = await write(p);
    await sql`update sig_research set status = 'done', brief = ${r.brief}, take = ${r.take}, take_line = ${r.takeLine},
      sources = ${JSON.stringify(r.sources)}::jsonb, model = ${r.model}, cost = ${r.cost} where id = ${id}`;
    console.log(`research #${id} (${market}): ${r.take}, $${r.cost.toFixed(3)}, ${r.searches} searches, ` +
      `${Math.round((Date.now() - started) / 1000)}s, ${r.model}`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    await sql`update sig_research set status = 'failed', error = ${msg.slice(0, 500)} where id = ${id}`;
    console.error(`research #${id} (${market}) failed: ${msg}`);
  }
}

const SYSTEM = `You research Polymarket prediction markets for a small team that copies trades by skilled wallets.
A tracked wallet just bought into the market below. Search the web, then write a short brief in plain English for
someone deciding in a few minutes whether to copy the bet.

Write exactly these five sections, each starting with its heading on its own line:
WHAT IT IS: what the market asks and exactly how it resolves (resolution source, deadline, edge cases).
LATEST NEWS: the most recent relevant developments, with dates.
WHAT'S MOVING THE PRICE: the specific claim, event or rumour driving the price right now.
RED FLAGS: is that driver confirmed by major credible outlets (wire services, major newspapers, official
statements), or does it trace back to one unverified or suspicious source: a new or unknown site, an unsourced
screenshot, a "leak", possible AI-made images or text, or outlets all citing each other? Name the original source
when you can. You cannot prove something is fake: say what is confirmed, by whom, and what is not confirmed.
If nothing looks suspicious, say so in one line.
TAKE: one line, starting with exactly one of "Backs the bet", "Against the bet" or "Unclear", then a dash and why.

Keep the whole brief under 250 words. No preamble before the first heading and nothing after the TAKE line.
Today is {today}.`;

function ask(p: Ping): string {
  const lines = [
    `Market: ${p.title ?? p.headline}`,
    `Link: ${p.url}`,
    p.outcome && `Outcome bought: ${p.outcome}`,
    p.price !== null && `Price paid: ${Math.round(p.price * 100)}¢ (the market's implied probability)`,
    p.usd !== null && `Size: $${Math.round(p.usd).toLocaleString("en-US")}`,
    p.wallets && `Wallet: ${p.wallets}`,
  ];
  return lines.filter(Boolean).join("\n");
}

async function write(p: Ping) {
  const client = new Anthropic();
  const messages: BetaMessageParam[] = [{ role: "user", content: ask(p) }];
  const system = SYSTEM.replace("{today}", new Date().toISOString().slice(0, 10));
  const replies: BetaMessage[] = [];
  for (let i = 0; i < 4; i++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: MAX_TOKENS,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default", // if the model declines, the API reruns it on a fallback model in the same call
      output_config: { effort: "medium" },
      system,
      tools: [{ type: "web_search_20260318", name: "web_search", max_uses: MAX_SEARCHES }],
      messages,
    });
    replies.push(res);
    if (res.stop_reason !== "pause_turn") break;
    messages.push({ role: "assistant", content: res.content }); // the server picks up where it paused
  }
  const last = replies[replies.length - 1];
  if (last.stop_reason === "refusal") throw new Error("The model declined to research this market.");
  if (last.stop_reason === "pause_turn") throw new Error("The search didn't finish.");

  const content = replies.flatMap((r) => r.content);
  const brief = briefText(content);
  if (!brief) throw new Error(`No brief came back (stopped: ${last.stop_reason}).`);
  const { take, line } = parseTake(brief);
  const searches = replies.reduce((n, r) => n + (r.usage.server_tool_use?.web_search_requests ?? 0), 0);
  return { brief, take, takeLine: line, sources: sources(content), model: last.model, cost: cost(replies, searches), searches };
}

/** The brief: the text written after the last search result. */
function briefText(content: BetaContentBlock[]): string {
  let start = 0;
  content.forEach((b, i) => { if (b.type === "web_search_tool_result") start = i + 1; });
  const text = content.slice(start).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
  const from = text.indexOf("WHAT IT IS");
  return from > 0 ? text.slice(from) : text;
}

function parseTake(brief: string): { take: Take; line: string } {
  const m = brief.match(/TAKE:\s*(.+)\s*$/i);
  const line = (m?.[1] ?? "").trim();
  const take: Take = /^backs/i.test(line) ? "backs" : /^against/i.test(line) ? "against" : "unclear";
  return { take, line: line || "Unclear" };
}

/** Cited pages first, then the other search results, without repeats. */
function sources(content: BetaContentBlock[]): Source[] {
  const out = new Map<string, Source>();
  for (const b of content) {
    if (b.type !== "text") continue;
    for (const c of b.citations ?? []) {
      if (c.type === "web_search_result_location" && !out.has(c.url)) out.set(c.url, { url: c.url, title: c.title ?? c.url });
    }
  }
  for (const b of content) {
    if (b.type !== "web_search_tool_result" || !Array.isArray(b.content)) continue;
    for (const r of b.content) if (!out.has(r.url)) out.set(r.url, { url: r.url, title: r.title || r.url });
  }
  return [...out.values()].slice(0, 12);
}

function cost(replies: BetaMessage[], searches: number): number {
  let usd = searches * PRICE.search;
  for (const { usage: u } of replies) {
    usd += (u.input_tokens * PRICE.input + u.output_tokens * PRICE.output +
      (u.cache_read_input_tokens ?? 0) * PRICE.cacheRead + (u.cache_creation_input_tokens ?? 0) * PRICE.cacheWrite) / 1e6;
  }
  return Math.round(usd * 10000) / 10000;
}
