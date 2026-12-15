/**
 * Signals sign-in: its own email + password accounts, separate from the site's shared password.
 * A session is a random token in an httpOnly cookie; the database keeps only its hash, so sessions can be ended
 * (sign out everywhere, password change) and a leaked database row can't be replayed.
 */
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db } from "./db";
import { DUMMY_HASH, newToken, sha256, verifyPassword } from "./crypto";

export const SESSION_COOKIE = "br_signals";
const SESSION_DAYS = 14;
const MAX_FAILS_PER_EMAIL = 5; // per 15 minutes
const MAX_FAILS_PER_IP = 20;

export type User = { id: number; email: string; name: string; isAdmin: boolean; telegramLinked: boolean; pushover: boolean };

type UserRow = {
  id: number;
  email: string;
  name: string;
  is_admin: boolean;
  telegram_chat_id: string | null;
  pushover_user: string | null;
};

function toUser(r: UserRow): User {
  return {
    id: r.id,
    email: r.email,
    name: r.name,
    isAdmin: r.is_admin,
    telegramLinked: r.telegram_chat_id !== null,
    pushover: !!r.pushover_user,
  };
}

/** The signed-in user, or null. */
export async function currentUser(): Promise<User | null> {
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const sql = await db();
  const rows = (await sql`
    select u.id, u.email, u.name, u.is_admin, u.telegram_chat_id, u.pushover_user
    from sig_sessions s join sig_users u on u.id = s.user_id
    where s.token_hash = ${sha256(token)} and s.expires > now()`) as UserRow[];
  return rows[0] ? toUser(rows[0]) : null;
}

/** The signed-in user; anyone else is sent to the sign-in page. Call it in every page and action. */
export async function requireUser(): Promise<User> {
  const user = await currentUser();
  if (!user) redirect("/signals/login");
  return user;
}

async function clientIp(): Promise<string> {
  const h = await headers();
  // On Vercel, x-forwarded-for is set by the platform; its first entry is the visitor.
  return (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
}

export type SignInResult = { ok: true } | { ok: false; error: string };

export async function signIn(emailRaw: string, password: string): Promise<SignInResult> {
  const email = emailRaw.trim().toLowerCase();
  const ip = await clientIp();
  const sql = await db();
  const buckets = [`email:${email}`, `ip:${ip}`];
  // the attempt is written first and counted with the rest: requests in parallel all see each other (Dec 2026 review)
  const mine = (await sql`insert into sig_login_failures (bucket) values (${buckets[0]}), (${buckets[1]})
                          returning ctid::text as row`) as { row: string }[];
  const [counts] = (await sql`
    select
      count(*) filter (where bucket = ${buckets[0]})::int as by_email,
      count(*) filter (where bucket = ${buckets[1]})::int as by_ip
    from sig_login_failures
    where bucket = any(${buckets}) and at > now() - interval '15 minutes'`) as { by_email: number; by_ip: number }[];
  if (counts.by_email > MAX_FAILS_PER_EMAIL || counts.by_ip > MAX_FAILS_PER_IP) {
    return { ok: false, error: "Too many tries. Wait 15 minutes and try again." };
  }

  const rows = (await sql`select id, pw_hash from sig_users where email = ${email}`) as { id: number; pw_hash: string }[];
  const good = await verifyPassword(password, rows[0]?.pw_hash ?? DUMMY_HASH);
  if (!rows[0] || !good) {
    await sql`delete from sig_login_failures where at < now() - interval '1 day'`;
    return { ok: false, error: "That email and password don't match." };
  }

  await sql`delete from sig_login_failures where bucket = ${buckets[0]} or ctid::text = any(${mine.map((m) => m.row)})`;
  await startSession(rows[0].id);
  return { ok: true };
}

export async function startSession(userId: number) {
  const token = newToken("ses");
  const sql = await db();
  await sql`delete from sig_sessions where user_id = ${userId} and expires < now()`;
  await sql`insert into sig_sessions (token_hash, user_id, expires)
            values (${sha256(token)}, ${userId}, now() + make_interval(days => ${SESSION_DAYS}))`;
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
}

export async function signOut(everywhere = false) {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) {
    const sql = await db();
    if (everywhere) {
      await sql`delete from sig_sessions where user_id = (select user_id from sig_sessions where token_hash = ${sha256(token)})`;
    } else {
      await sql`delete from sig_sessions where token_hash = ${sha256(token)}`;
    }
  }
  jar.delete(SESSION_COOKIE);
}
