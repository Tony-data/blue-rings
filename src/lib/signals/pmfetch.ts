/** Server only: Polymarket Data API reads shared across page loads on a warm server, so a few open boards don't
 *  multiply into a 429 (each board load reads the account plus every watched wallet). Fresh for TTL; one request in
 *  flight per URL; when Polymarket refuses or times out, the last good answer is served for up to STALE_MS. */
const TTL_MS = 20_000, STALE_MS = 15 * 60_000;
type Hit = { at: number; body: unknown };
const memo = new Map<string, Hit>(), flight = new Map<string, Promise<Hit>>();

/** When the newest stale answer served was really read (ms), or null if every recent read was fresh. */
export let staleAt: number | null = null;

export async function getJson(url: string): Promise<unknown> {
  const hit = memo.get(url);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.body;
  let p = flight.get(url);
  if (!p) {
    p = (async () => {
      // fresh every time on Polymarket's side: no Vercel cache writes
      const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8_000) });
      if (!res.ok) throw new Error(`${new URL(url).pathname.split("/").pop()} answered HTTP ${res.status}`);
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
