/**
 * Keys for programs, not people: the Mac watcher ("watcher", may add pings) and each person's approve helper
 * ("helper", may read and finish that person's approvals). Shown once when made; stored only as hashes.
 */
import { db } from "./db";
import { newToken, sha256 } from "./crypto";

export type KeyKind = "watcher" | "helper";

export async function createKey(userId: number, kind: KeyKind, label: string): Promise<string> {
  const key = newToken(kind === "watcher" ? "brw" : "brh");
  const sql = await db();
  await sql`insert into sig_keys (key_hash, user_id, kind, label) values (${sha256(key)}, ${userId}, ${kind}, ${label})`;
  return key;
}

/** The user a request's `Authorization: Bearer <key>` belongs to, if it's a live key of this kind. */
export async function keyOwner(request: Request, kind: KeyKind): Promise<number | null> {
  const m = /^Bearer (\S{20,200})$/.exec(request.headers.get("authorization") ?? "");
  if (!m) return null;
  const sql = await db();
  const rows = (await sql`
    update sig_keys k set last_used = now()
    from sig_users u
    where k.key_hash = ${sha256(m[1])} and k.kind = ${kind} and u.id = k.user_id
      and (k.kind = 'helper' or u.is_admin)
    returning k.user_id`) as { user_id: number }[];
  return rows[0]?.user_id ?? null;
}

export async function listKeys(userId: number) {
  const sql = await db();
  return (await sql`
    select substr(key_hash, 1, 12) as id, kind, label, created, last_used from sig_keys
    where user_id = ${userId} order by created desc`) as {
    id: string;
    kind: KeyKind;
    label: string;
    created: string;
    last_used: string | null;
  }[];
}

export async function revokeKey(userId: number, id: string) {
  const sql = await db();
  await sql`delete from sig_keys where user_id = ${userId} and substr(key_hash, 1, 12) = ${id}`;
}
