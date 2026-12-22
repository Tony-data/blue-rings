/**
 * The shared list of watched wallets. People add a username, profile link or address here; the Mac watcher looks it
 * up (it has the Polymarket tools), fills in the wallet and its stats, and watches every active one.
 */
import { ring } from "./bell";
import { db, getSetting, setSetting } from "./db";

export const WALLET = /^0x[0-9a-f]{40}$/;
const MAX_WALLETS = 100;

export type Profile = {
  name: string;
  cash: number;
  positions_value: number;
  open_positions: number;
  markets_traded: number;
  trade_count: number;
  volume_usd: number;
  all_time_pnl: number;
  joined: number;
  last_trade: number | null;
  skill: { z: number; n_eff: number; n_bets: number; staked: number; pnl: number; judged: boolean };
};

export type WatchedWallet = {
  id: number;
  query: string;
  wallet: string | null;
  label: string | null;
  state: "pending" | "active" | "failed";
  error: string | null;
  profile: Profile | null;
  addedBy: string | null;
  updated: string;
};

export async function listWallets(): Promise<WatchedWallet[]> {
  const sql = await db();
  const rows = (await sql`
    select id, query, wallet, label, state, error, profile, added_by, updated from sig_wallets
    order by state = 'active', added desc`) as (Omit<WatchedWallet, "addedBy" | "updated"> & { added_by: string | null; updated: unknown })[];
  return rows.map(({ added_by, updated, ...r }) => ({ ...r, addedBy: added_by, updated: String(updated) }));
}

export async function addWallet(query: string, by: string): Promise<string | null> {
  const q = query.trim().slice(0, 200);
  if (!q) return "Paste a username, profile link or wallet address.";
  const sql = await db();
  const [{ n }] = (await sql`select count(*)::int as n from sig_wallets where state <> 'failed'`) as { n: number }[];
  if (n >= MAX_WALLETS) return `The list is full (${MAX_WALLETS} wallets). Remove one first.`;
  const address = /0x[0-9a-fA-F]{40}/.exec(q)?.[0].toLowerCase();
  if (address) {
    const have = (await sql`select state from sig_wallets where wallet = ${address}`) as { state: string }[];
    if (have[0]?.state === "active") return "That wallet is already on the list.";
  }
  await sql`delete from sig_wallets where state = 'failed' and lower(query) = lower(${q})`;
  await sql`insert into sig_wallets (query, state, added_by) values (${q}, 'pending', ${by})`;
  ring(); // a watcher looks it up
  return null;
}

export async function removeWallet(id: number) {
  const sql = await db();
  await sql`delete from sig_wallets where id = ${id}`;
  ring();
}

/** Only the numbers the page shows, so a bad payload can't put anything else in the table. */
export function cleanProfile(v: unknown): Profile | null {
  if (!v || typeof v !== "object") return null;
  const p = v as Record<string, unknown>;
  const n = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  const k = (p.skill && typeof p.skill === "object" ? p.skill : {}) as Record<string, unknown>;
  return {
    name: typeof p.name === "string" ? p.name.slice(0, 100) : "",
    cash: n(p.cash),
    positions_value: n(p.positions_value),
    open_positions: n(p.open_positions),
    markets_traded: n(p.markets_traded),
    trade_count: n(p.trade_count),
    volume_usd: n(p.volume_usd),
    all_time_pnl: n(p.all_time_pnl),
    joined: n(p.joined),
    last_trade: typeof p.last_trade === "number" ? p.last_trade : null,
    skill: { z: n(k.z), n_eff: n(k.n_eff), n_bets: n(k.n_bets), staked: n(k.staked), pnl: n(k.pnl), judged: k.judged === true },
  };
}

/** The watcher's side: seed once from its own list, then report lookups, stats, and its own adds/removes. */
export async function seeded() {
  return (await getSetting("wallets_seeded")) === "1";
}

export async function seed(wallets: { wallet: string; label: string }[]) {
  if (await seeded()) return;
  for (const w of wallets) await upsert(w.wallet, w.label, null);
  await setSetting("wallets_seeded", "1");
}

export async function upsert(wallet: string, label: string, profile: Profile | null, by = "Mac") {
  const sql = await db();
  await sql`
    insert into sig_wallets (query, wallet, label, state, profile, added_by)
    values (${wallet}, ${wallet}, ${label}, 'active', ${profile ? JSON.stringify(profile) : null}, ${by})
    on conflict (wallet) do update set state = 'active', error = null, -- the label stays: stakes and "never auto-buy" go by it
      label = coalesce(sig_wallets.label, excluded.label),
      profile = coalesce(excluded.profile, sig_wallets.profile), updated = now()`;
}

export async function resolved(id: number, r: { wallet: string; label: string; profile: Profile | null } | { error: string }) {
  const sql = await db();
  if ("error" in r) {
    await sql`update sig_wallets set state = 'failed', error = ${r.error}, updated = now() where id = ${id} and state = 'pending'`;
    return;
  }
  const other = (await sql`select id from sig_wallets where wallet = ${r.wallet} and id <> ${id}`) as { id: number }[];
  if (other.length) {
    // already on the list under another entry: keep that one, drop this duplicate
    await sql`delete from sig_wallets where id = ${id}`;
    await upsert(r.wallet, r.label, r.profile);
    return;
  }
  await sql`
    update sig_wallets set wallet = ${r.wallet}, label = ${r.label}, state = 'active', error = null,
      profile = ${r.profile ? JSON.stringify(r.profile) : null}, updated = now()
    where id = ${id}`;
}

export async function updateProfiles(list: { wallet: string; profile: Profile }[]) {
  const sql = await db();
  for (const { wallet, profile } of list) {
    await sql`update sig_wallets set profile = ${JSON.stringify(profile)}, updated = now() where wallet = ${wallet}`;
  }
}

export async function removeByWallet(wallet: string) {
  const sql = await db();
  await sql`delete from sig_wallets where wallet = ${wallet}`;
  ring();
}
