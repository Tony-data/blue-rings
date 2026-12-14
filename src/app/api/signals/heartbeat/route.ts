/**
 * Is the Mac watcher alive? It POSTs here every 10 seconds (watcher key); signed-in pages GET it for the status badge.
 */
import { currentUser } from "@/lib/signals/auth";
import { getSetting, setSetting } from "@/lib/signals/db";
import { keyOwner } from "@/lib/signals/keys";

export type Heartbeat = {
  at: number; ago: number | null; error: string | null; wallets: number;
  version: string | null; started: number | null; updateError: string | null; // running commit, start, last update failure
};

const text = (v: unknown, n: number) => (typeof v === "string" && v ? v.slice(0, n) : null);

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);

export async function POST(request: Request) {
  if (!(await keyOwner(request, "watcher"))) return Response.json({ error: "unauthorized" }, { status: 401 });
  let b: Record<string, unknown>;
  try {
    b = await request.json();
  } catch {
    return Response.json({ error: "bad json" }, { status: 400 });
  }
  const beat: Heartbeat = {
    at: Date.now() / 1000,
    ago: num(b.ago),
    error: typeof b.error === "string" && b.error ? b.error.slice(0, 200) : null,
    wallets: num(b.wallets) ?? 0,
    version: text(b.version, 20),
    started: num(b.started),
    updateError: text(b.update_error, 300),
  };
  await setSetting("heartbeat", JSON.stringify(beat));
  // an owner pressed "Update & restart watcher": the Mac acts on a request newer than its own start
  return Response.json({ ok: true, restart: Number(await getSetting("restart_request")) || null });
}

export async function GET() {
  if (!(await currentUser())) return Response.json({ error: "unauthorized" }, { status: 401 });
  const raw = await getSetting("heartbeat");
  return Response.json(
    { now: Date.now() / 1000, beat: raw ? (JSON.parse(raw) as Heartbeat) : null },
    { headers: { "Cache-Control": "no-store" } },
  );
}
