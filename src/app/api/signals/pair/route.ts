/**
 * Pairing a computer without copying keys: the computer asks for a pairing (POST), opens /signals/pair?id=… in the
 * browser, the signed-in owner presses Approve, and the computer collects its keys once (GET with its poll secret).
 * Pairings last 10 minutes; keys are handed over once and the row is deleted.
 */
import { randomInt } from "node:crypto";
import { headers } from "next/headers";
import { db } from "@/lib/signals/db";
import { newToken, sha256 } from "@/lib/signals/crypto";

const MAX_PER_HOUR = 10;

export async function POST() {
  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const sql = await db();
  const [{ n }] = (await sql`select count(*)::int as n from sig_login_failures
                            where bucket = ${`pair:${ip}`} and at > now() - interval '1 hour'`) as { n: number }[];
  if (n >= MAX_PER_HOUR) return Response.json({ error: "too many pairing requests" }, { status: 429 });
  await sql`insert into sig_login_failures (bucket) values (${`pair:${ip}`})`;
  await sql`delete from sig_pairs where expires < now()`;
  const id = newToken("pair").slice(5, 29);
  const poll = newToken("poll");
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await sql`insert into sig_pairs (id, poll_hash, code, expires) values (${id}, ${sha256(poll)}, ${code}, now() + interval '10 minutes')`;
  return Response.json({ id, poll, code });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  const id = url.searchParams.get("id") ?? "";
  const poll = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const sql = await db();
  const rows = (await sql`select payload from sig_pairs where id = ${id} and poll_hash = ${sha256(poll)} and expires > now()`) as {
    payload: string | null;
  }[];
  if (!rows[0]) return Response.json({ error: "unknown or expired pairing" }, { status: 404 });
  if (!rows[0].payload) return Response.json({ pending: true });
  await sql`delete from sig_pairs where id = ${id}`;
  return Response.json(JSON.parse(rows[0].payload));
}
