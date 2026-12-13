/**
 * Password gate for keeping the site private.
 * The session cookie is "<expiry>.<signature>": an HMAC over the expiry, keyed by SITE_PASSWORD plus a server-only
 * secret (SESSION_SECRET, or else the database connection string, which never leaves the server).
 * - It stops working on its own after SESSION_DAYS (the browser can't extend it).
 * - Changing SITE_PASSWORD (or that secret) signs everyone out.
 * - A stolen cookie can't be used to guess the password offline.
 */

export const AUTH_COOKIE = "br_session";
export const SESSION_DAYS = 30;

async function sign(password: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(`${password}\u0000${process.env.SESSION_SECRET ?? process.env.DATABASE_URL ?? ""}`),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(message));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** A new session cookie value, valid for SESSION_DAYS. */
export async function newSessionToken(password: string): Promise<string> {
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 24 * 60 * 60;
  return `${expires}.${await sign(password, `blue-rings:session:v2:${expires}`)}`;
}

/** Whether a cookie value is a live session for this password. */
export async function isValidSession(token: string, password: string): Promise<boolean> {
  const [exp, sig] = token.split(".");
  const expires = Number(exp);
  if (!sig || !Number.isInteger(expires) || expires < Date.now() / 1000) return false;
  return safeEqual(sig, await sign(password, `blue-rings:session:v2:${expires}`));
}

/** Compares a typed password with the real one without leaking, through timing, how much of it matched. */
export async function passwordMatches(attempt: string, password: string): Promise<boolean> {
  const [a, b] = await Promise.all([sign(attempt, "blue-rings:check"), sign(password, "blue-rings:check")]);
  return safeEqual(a, b);
}

/** Constant-time string comparison. */
export function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
