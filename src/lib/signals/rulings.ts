/** Server only: Polymarket's rulings on unclear or disputed markets (Ando, 20 Dec 2026). Polymarket writes them on the
 *  Polygon chain, not in its API: first a warning ("if a clarification is to be issued, it will be at 10:00 PM ET ..."),
 *  then, an hour or so later, the ruling. Owners are told about both, and about new disputes, on bets the account holds;
 *  rulings on any market we pinged in the last 30 days are kept for the Rulings page, and the daily review
 *  (Claude, on Ando's PC) reads each one and labels it common sense or technicality in rulings-history.json. Nothing is bought or sold on them: the price has already moved by the time a ruling can
 *  be read (pmt-research FINDINGS, "Buying on Polymarket's on-chain rulings"). */
import { accountPositions, type Pos } from "./account";
import { db, getSetting, setSetting } from "./db";
import { telegramAll } from "./phone";
import HISTORY from "./rulings-history.json";

// Polymarket's three older resolution contracts and their "clarification posted" event (checked against 43,071 of them)
const ADAPTERS = ["0x65070be91477460d8a7aeeb94ef92fe056c2f2a7", "0x69c47de9d4d3dad79590d61b9e05918e03775f24", "0x2f5e3684cb1f318ec51b00edba38d79ac2c0aa9d"];
const TOPIC = "0x0059e11815211969c0c4aaf3f498b52b6c2f2d14f286275d0862d70de22a836b";
/** Markets made since December 2026 ("v2") are on this newer contract. It knows a market by its condition id, posts the whole
 *  rules again with each note added at the end, and is the only place a dispute shows: the API leaves it out. */
const V2 = "0x53703dd6129d723066b6362510e5ae2fecd48218";
const V2_NOTE = "0x5061ad2ed550b0781f3940989ca7175019751d1c365d7df449b7f9d3d2dad46e";
const V2_RESET = "0x1697ba06de6a0e2a38dc4c609ab93189957850e912bf756d09d120dd72bf3a71"; // asked again: 1 after a dispute, 2 after a ruling
const V2_DISPUTED = "0x0da82188464da1355b490ee42a526c28580146c7541d74b2b93ac12ddd75cab2"; // a second dispute
/** Who posts Polymarket's notes. Anyone can write one on the older contracts, and on 21 and 22 December 2026 a stranger did. */
const POLYMARKET = ["ac9930b2ae455a671b62de86876a7e8587825294", "f43d55f3a8b7484ed4b6931f93cb6f9ef5dd369d", "000012e0009c84078c4924fba808a41b9f67527f"];
const RPCS = ["https://polygon-bor-rpc.publicnode.com", "https://gateway.tenderly.co/public/polygon"];
const MAX_BLOCKS = 9_000; // a read's limit on the first node: about 4 hours of blocks
const OCT = Date.UTC(2026, 9, 1) / 1000;

export type Lean = "plain" | "technical" | "unclear";
export type Ruling = { id: number | null; at: number; title: string; side: string | null; lean: Lean | null; why: string | null; text: string | null };

export async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  let error = "";
  for (const url of RPCS) {
    try {
      const res = await fetch(url, { method: "POST", cache: "no-store", signal: AbortSignal.timeout(8_000),
        headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const b = (await res.json()) as { result?: T; error?: { message?: string } };
      if (b.result !== undefined && b.result !== null) return b.result;
      error = b.error?.message ?? `HTTP ${res.status}`;
    } catch (err) {
      error = String(err);
    }
  }
  throw new Error(`${method}: ${error}`);
}

/** The text of a clarification event: one ABI-encoded byte string. */
export function decode(data: string): string {
  const b = Buffer.from(data.slice(2), "hex");
  const len = Number(BigInt("0x" + b.subarray(32, 64).toString("hex")));
  return b.subarray(64, 64 + len).toString("utf8").trim();
}

/** What a v2 note adds: what follows the market's own rules, from its last warning on. If the rules read otherwise, the last paragraph.
 *  Right on all 410 notes of December 2026. ponytail: a warning with a second paragraph (1 in 157) would read as a ruling. */
function added(data: string, rules: string): string {
  const now = (JSON.parse(decode(data)) as { description: string }).description.trim();
  const parts = ((rules && now.startsWith(rules) && now.slice(rules.length).trim()) || now.slice(now.lastIndexOf("\n\n") + 1).trim()).split(/\n\s*\n/);
  return parts.slice(parts.slice(0, -1).findLastIndex(isWarning) + 1).join("\n\n");
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** When a warning says the ruling would come (seconds), e.g. "it will be at 10:00 PM ET on December 19, 2026"; null if
 *  it isn't a warning or the time can't be read. `year` is used when the warning leaves it out. */
export function rulingTime(text: string, year: number): number | null {
  const m = text.match(/it will be at (\d{1,2})(?::(\d{2}))?\s*(AM|PM) ET on (\w+) (\d{1,2})(?:, (\d{4}))?/i);
  const month = m ? MONTHS.indexOf(m[4].toLowerCase()) : -1;
  if (!m || month < 0) return null;
  const hour = (Number(m[1]) % 12) + (m[3].toUpperCase() === "PM" ? 12 : 0);
  const asUtc = Date.UTC(Number(m[6] ?? year), month, Number(m[5]), hour, Number(m[2] ?? 0));
  // New York is 4 or 5 hours behind: take the one that reads back as the same hour there
  for (const off of [4, 5]) {
    const t = asUtc + off * 3600_000;
    if (Number(new Date(t).toLocaleString("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" })) === hour) return t / 1000;
  }
  return null;
}

export const isWarning = (text: string) => /if a clarification is (to be )?issued/i.test(text);

/** The end of a ruling, where the decision is, without links: whole sentences, about `max` characters. */
export function gist(text: string, max = 320): string {
  const flat = text.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  let out = "";
  for (const s of (flat.match(/[^.!?]+(?:[.!?]+["”’)]*|$)/g) ?? [flat]).reverse()) {
    if (out && out.length + s.length > max) break;
    out = s + out;
  }
  return out.trim().slice(-600);
}

/** Every ruling we have, newest first: the labelled ones, and live ones the daily review hasn't read yet. */
export async function rulings(): Promise<Ruling[]> {
  const sql = await db();
  const rows = (await sql`select id, question, extract(epoch from at)::float as at, title, text from sig_rulings where kind = 'ruling' order by at desc limit 200`) as
    { id: number; question: string; at: number; title: string; text: string }[];
  const labelled = HISTORY as { at: number; title: string; side: string; lean: string; why: string; covers?: string[] }[];
  const read = (r: { question: string; at: number }) => labelled.some((h) => h.covers?.includes(r.question) && Math.abs(h.at - r.at) < 6 * 3600);
  return [...rows.filter((r) => !read(r)).map((r) => ({ id: r.id, at: r.at, title: r.title, text: r.text, side: null, lean: null, why: null })),
    ...labelled.map((h) => ({ id: null, at: h.at, title: h.title, side: h.side, lean: h.lean as Lean, why: h.why, text: null }))].sort((a, b) => b.at - a.at);
}

/** How many of the clear rulings went the common-sense way, since 1 October 2026 and before. */
export function tally(rs: Pick<Ruling, "at" | "lean">[]) {
  const n = (keep: (at: number) => boolean) => {
    const plain = rs.filter((r) => keep(r.at) && r.lean === "plain").length, technical = rs.filter((r) => keep(r.at) && r.lean === "technical").length;
    return { plain, clear: plain + technical };
  };
  return { since: n((at) => at >= OCT), before: n((at) => at < OCT) };
}

export async function trendLine(): Promise<string> {
  const { since } = tally(await rulings());
  return `Since October, common sense beat technicalities in ${since.plain} of ${since.clear} clear rulings.`;
}

const sydney = (t: number) => new Date(t * 1000).toLocaleString("en-AU", { timeZone: "Australia/Sydney", weekday: "short", hour: "numeric", minute: "2-digit" });

/** A line for a new ping on a market with a ruling pending, or null. */
export async function pendingNote(tokenId: string): Promise<string | null> {
  const sql = await db();
  const [w] = (await sql`select extract(epoch from at)::float as at, text from sig_rulings w where kind = 'warning' and ${tokenId} = any(tokens)
    and at > now() - interval '1 day' and not exists (select 1 from sig_rulings r where r.kind = 'ruling' and r.question = w.question and r.at > w.at)
    order by at desc limit 1`) as { at: number; text: string }[];
  const due = w && rulingTime(w.text, new Date(w.at * 1000).getUTCFullYear());
  return due && due > Date.now() / 1000 - 600 ? `⚖️ Polymarket is due to rule on this market ${sydney(due)} (Sydney)` : null;
}

type Meta = { title: string; url: string; rules: string; tokens: string[]; questions: string[]; disputes: number };
const metas = new Map<string, Meta>(); // token -> its market, kept while this server lives
const missed = new Map<string, number>(); // token -> when Polymarket didn't list it (ms)

async function load(tokens: string[]) {
  for (let i = 0; i < tokens.length; i += 40) {
    const chunk = tokens.slice(i, i + 40);
    const q = new URLSearchParams([...chunk.map((t) => ["clob_token_ids", t]), ["limit", "80"]]);
    const res = await fetch(`https://gamma-api.polymarket.com/markets?${q}`, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
    if (!res.ok) throw new Error(`markets answered HTTP ${res.status}`);
    for (const m of (await res.json()) as { question?: string; slug?: string; clobTokenIds?: string; questionID?: string; negRiskRequestID?: string;
      version?: string; conditionId?: string; description?: string; umaResolutionStatuses?: string; events?: { slug?: string }[] }[]) {
      const ids = JSON.parse(m.clobTokenIds ?? "[]") as string[];
      const meta: Meta = {
        title: m.question ?? "?", tokens: ids, rules: (m.description ?? "").trim(),
        questions: (m.version === "v2" ? [m.conditionId] : [m.questionID, m.negRiskRequestID]).filter((x): x is string => !!x).map((x) => x.toLowerCase()),
        url: m.events?.[0]?.slug ? `https://polymarket.com/event/${m.events[0].slug}${m.slug ? `/${m.slug}` : ""}` : "https://polymarket.com",
        disputes: (JSON.parse(m.umaResolutionStatuses || "[]") as string[]).filter((s) => s === "disputed").length,
      };
      for (const t of ids) metas.set(t, meta);
    }
    for (const t of chunk) if (!metas.has(t)) missed.set(t, Date.now()); // closed, or not listed: look again in an hour
  }
}

let last = 0;

/** About once a minute, from the watchers' heartbeats. */
export async function checkRulings(force = false) {
  if (!force && Date.now() - last < 60_000) return;
  last = Date.now();
  const sql = await db();
  const held = (await accountPositions()).filter((p) => p.status === "OPEN" && p.current_size >= 1);
  const pinged = (await sql`select distinct token_id from sig_pings where kind = 'trade' and side = 'BUY' and token_id is not null
    and received > now() - interval '30 days'`) as { token_id: string }[];
  const heldIds = held.map((p) => p.token_id);
  await load([...new Set([...heldIds, // held: read every time, for new disputes
    ...pinged.map((p) => p.token_id).filter((t) => !metas.has(t) && Date.now() - (missed.get(t) ?? 0) > 3600_000)])]);
  const news: string[] = [];
  const mine = (m: Meta) => held.filter((p) => m.tokens.includes(p.token_id));
  const bet = (p: Pos, m: Meta) => `${m.title} · ${p.outcome}\nWe paid ${(p.avg_price * 100).toFixed(1)}¢, now ${(p.current_price * 100).toFixed(1)}¢ ($${p.current_value.toFixed(0)})`;
  const disputed = (m: Meta) => {
    for (const p of mine(m)) if (p.current_price > 0.01) news.push(`⚖️ The result of a bet we hold is being disputed\n${bet(p, m)}\nIt can take days to settle.\n${m.url}`);
  };

  // 1. New disputes on our bets, older contracts. The first look at a market only records how many it has had.
  for (const m of new Set(heldIds.flatMap((t) => metas.get(t) ?? []))) {
    if (!m.questions.length) continue;
    const [was] = (await sql`select n from sig_disputes where question = ${m.questions[0]}`) as { n: number }[];
    if (was && was.n >= m.disputes) continue;
    const won = (await sql`insert into sig_disputes (question, n) values (${m.questions[0]}, ${m.disputes})
      on conflict (question) do update set n = excluded.n where sig_disputes.n < excluded.n returning n`) as unknown[];
    if (was && won.length) disputed(m);
  }

  // 2. Warnings, rulings and v2 disputes posted since the last look. The block is only moved on once everything up to it is stored.
  const byQuestion = new Map<string, Meta>();
  for (const t of [...heldIds, ...pinged.map((p) => p.token_id)]) for (const q of metas.get(t)?.questions ?? []) byQuestion.set(q, metas.get(t)!);
  const head = Number(await rpc<string>("eth_blockNumber", [])) - 5; // a few blocks back, so every node has them
  const from = Number((await getSetting("rulings_block")) ?? head) + 1;
  const to = Math.min(head, from + MAX_BLOCKS - 1), ids = [...byQuestion.keys()];
  if (to >= from) {
    for (let i = 0; i < ids.length; i += 100) {
      const logs = await rpc<{ topics: string[]; data: string; transactionHash: string; blockTimestamp?: string }[]>("eth_getLogs",
        [{ address: [...ADAPTERS, V2], topics: [[TOPIC, V2_NOTE, V2_RESET, V2_DISPUTED], ids.slice(i, i + 100)], fromBlock: `0x${from.toString(16)}`, toBlock: `0x${to.toString(16)}` }]);
      for (const l of logs) {
        const question = l.topics[1].toLowerCase(), m = byQuestion.get(question);
        if (!m) continue;
        const note = l.topics[0] === TOPIC || l.topics[0] === V2_NOTE, own = POLYMARKET.includes(l.topics.at(-1)!.slice(-40).toLowerCase());
        if (!note || !own) { // a v2 dispute, or a stranger's note: only told, and written down so two servers don't both tell it
          if (!mine(m).length || (l.topics[0] === V2_RESET && Number(l.data.slice(0, 66)) !== 1)) continue;
          const won = (await sql`insert into sig_disputes (question, n) values (${l.transactionHash + question}, 1) on conflict do nothing returning n`) as unknown[];
          if (!won.length) continue;
          if (!note) disputed(m);
          else for (const p of mine(m)) news.push(`⚠️ Someone who isn't Polymarket posted a note on a bet we hold\n${bet(p, m)}\nIgnore it unless the market page shows it too.\n${m.url}`);
          continue;
        }
        const text = l.topics[0] === V2_NOTE ? added(l.data, m.rules) : decode(l.data), at = l.blockTimestamp ? Number(l.blockTimestamp) : Math.floor(Date.now() / 1000), warning = isWarning(text);
        const won = (await sql`insert into sig_rulings (question, kind, at, title, url, tokens, text)
          values (${question}, ${warning ? "warning" : "ruling"}, to_timestamp(${at}), ${m.title}, ${m.url}, ${m.tokens}, ${text})
          on conflict do nothing returning id`) as unknown[];
        if (!won.length) continue; // another server told you first
        const due = warning ? rulingTime(text, new Date(at * 1000).getUTCFullYear()) : null;
        for (const p of mine(m)) news.push(warning
          ? `⚖️ Polymarket is about to rule on a bet we hold${due ? `: ${sydney(due)} (Sydney)` : ""}\n${bet(p, m)}\nEvery warning like this since June (58 disputes) led to a ruling, and the side under 50¢ won about 1 in 5. Open orders are cancelled then. ${await trendLine()}\n${m.url}`
          : `⚖️ Polymarket has ruled on a bet we hold\n${bet(p, m)}\n“${gist(text)}”\n${m.url}`);
      }
    }
    await setSetting("rulings_block", String(to));
  } else if ((await getSetting("rulings_block")) === null) await setSetting("rulings_block", String(head)); // first run: from here on
  await setSetting("rulings_checked", String(Math.floor(Date.now() / 1000))); // shown on the Rulings page
  if (news.length) await telegramAll(news.join("\n\n"));
}
