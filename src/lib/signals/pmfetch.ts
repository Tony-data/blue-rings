/** Server only: Polymarket Data API reads shared across page loads on a warm server, so a few open boards don't
 *  multiply into a 429 (each board load reads the account plus every watched wallet). Fresh for TTL; one request in
 *  flight per URL; when Polymarket refuses or times out, the last good answer is served for up to STALE_MS. After a 429
 *  that endpoint is left alone for as long as Polymarket says (a minute if it doesn't): asking again extends the limit
 *  (20 Dec 2026: the board's own refreshes kept it blank for over 10 minutes). */
const TTL_MS = 20_000, STALE_MS = 15 * 60_000;
type Hit = { at: number; body: unknown };
const memo = new Map<string, Hit>(), flight = new Map<string, Promise<Hit>>();
const COOL_MS = 60_000, COOL_MAX_MS = 10 * 60_000;
const blockedUntil = new Map<string, number>(); // endpoint path -> when to ask again (ms)

/** When the newest stale answer served was really read (ms), or null if every recent read was fresh. */
export let staleAt: number | null = null;

export async function getJson(url: string, ttlMs = TTL_MS): Promise<unknown> {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < ttlMs) return hit.body;
  const path = new URL(url).pathname;
  let p = flight.get(url);
  if (!p) {
    p = (async () => {
      if (Date.now() < (blockedUntil.get(path) ?? 0)) throw new Error(`${path.split("/").pop()} answered HTTP 429`);
      // fresh every time on Polymarket's side: no Vercel cache writes
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
      if (res.status === 429) {
        const s = Number(res.headers.get("retry-after"));
        blockedUntil.set(path, Date.now() + (s > 0 ? Math.min(s * 1000, COOL_MAX_MS) : COOL_MS));
      }
      if (!res.ok) throw new Error(`${path.split("/").pop()} answered HTTP ${res.status}`);
      const got = { at: Date.now(), body: await res.json() };
      memo.set(url, got);
      return got;
    })().finally(() => flight.delete(url));
    flight.set(url, p);
  }
  try {
    const got = await p;
    staleAt = null;
    return got.body;
  } catch (err) {
    if (hit && Date.now() - hit.at < STALE_MS) {
      staleAt = hit.at;
      return hit.body;
    }
    throw err;
  }
}
