/**
 * Does everything work? 200 if so, 503 with the names of what doesn't. A clock outside this system asks twice a day
 * (Polymarket-Tools/.github/workflows/alive.yml) and e-mails when the answer isn't 200, or when there is none: every other
 * alarm runs on the watchers' heartbeats and goes out by Telegram, so with both computers off, or this site, its database
 * or Telegram down, all of them were silent. No key needed: a stranger learns only which part is down.
 */
import { connection } from "next/server";
import { broken } from "@/lib/signals/health";
import { reportDue } from "@/lib/signals/report";

export async function GET() {
  await connection(); // asked fresh every time, never prerendered
  const down = await broken(reportDue(new Date(Date.now() - 3 * 3600_000))).catch((err) => { // 3 hours' grace for the report
    console.error("alive check failed", err);
    return ["database"];
  });
  return Response.json({ ok: !down.length, down }, { status: down.length ? 503 : 200, headers: { "Cache-Control": "no-store" } });
}
