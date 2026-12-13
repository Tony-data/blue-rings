/**
 * The Mac watcher's view of the shared wallet list (Authorization: Bearer <watcher key>).
 * GET: the list, including names people added that still need looking up.
 * POST: one of { seed: [{wallet, label}] }, { resolved: {id, wallet, label, profile} | {id, error} },
 *       { profiles: [{wallet, profile}] }, { upsert: {wallet, label, profile} }, { remove: wallet }.
 */
import { keyOwner } from "@/lib/signals/keys";
import {
  WALLET, cleanProfile, listWallets, removeByWallet, resolved, seed, seeded, updateProfiles, upsert,
} from "@/lib/signals/wallets";

const unauthorized = () => Response.json({ error: "unauthorized" }, { status: 401 });
const bad = (why: string) => Response.json({ error: why }, { status: 400 });
const label = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 100) : null);

export async function GET(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return unauthorized();
  const wallets = await listWallets();
  return Response.json({
    seeded: await seeded(),
    wallets: wallets.map(({ id, query, wallet, label, state }) => ({ id, query, wallet, label, state })),
  });
}

export async function POST(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return unauthorized();
  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return bad("bad json");
  }
  if (Array.isArray(b.seed)) {
    const list = b.seed
      .filter((w): w is { wallet: string; label: string } => WALLET.test(String(w?.wallet)) && !!label(w?.label))
      .slice(0, 100);
    await seed(list.map((w) => ({ wallet: w.wallet, label: label(w.label)! })));
    return Response.json({ ok: true });
  }
  if (b.resolved && typeof b.resolved === "object") {
    const r = b.resolved as Record<string, unknown>;
    if (typeof r.id !== "number") return bad("id");
    if (typeof r.error === "string") await resolved(r.id, { error: r.error.slice(0, 300) });
    else if (WALLET.test(String(r.wallet)) && label(r.label))
      await resolved(r.id, { wallet: String(r.wallet), label: label(r.label)!, profile: cleanProfile(r.profile) });
    else return bad("wallet");
    return Response.json({ ok: true });
  }
  if (Array.isArray(b.profiles)) {
    const list = b.profiles.filter((p) => WALLET.test(String(p?.wallet))).slice(0, 100);
    await updateProfiles(list.map((p) => ({ wallet: String(p.wallet), profile: cleanProfile(p.profile)! })).filter((p) => p.profile));
    return Response.json({ ok: true });
  }
  if (b.upsert && typeof b.upsert === "object") {
    const u = b.upsert as Record<string, unknown>;
    if (!WALLET.test(String(u.wallet)) || !label(u.label)) return bad("wallet");
    await upsert(String(u.wallet), label(u.label)!, cleanProfile(u.profile));
    return Response.json({ ok: true });
  }
  if (typeof b.remove === "string" && WALLET.test(b.remove)) {
    await removeByWallet(b.remove);
    return Response.json({ ok: true });
  }
  return bad("nothing to do");
}
