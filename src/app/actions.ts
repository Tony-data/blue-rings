"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { AUTH_COOKIE, SESSION_DAYS, newSessionToken, passwordMatches } from "@/lib/auth-token";
import { db } from "@/lib/signals/db";

const MAX_FAILS_PER_IP = 10; // per 15 minutes

/** Failed tries from this address in the last 15 minutes (shared with Signals' sign-in table). Null without a database. */
async function recentFailures(bucket: string): Promise<number | null> {
  if (!process.env.DATABASE_URL) return null;
  const sql = await db();
  const [r] = (await sql`select count(*)::int as n from sig_login_failures
                         where bucket = ${bucket} and at > now() - interval '15 minutes'`) as { n: number }[];
  return r.n;
}

/** `tries` changes on every failed attempt so the form can replay its "shake". */
export type LoginState = { error: string | null; tries: number };

export async function login(prev: LoginState, formData: FormData): Promise<LoginState> {
  const password = process.env.SITE_PASSWORD;
  if (!password) {
    return { error: "The site password hasn't been set up yet (SITE_PASSWORD).", tries: prev.tries + 1 };
  }

  const ip = ((await headers()).get("x-forwarded-for") ?? "").split(",")[0].trim() || "unknown";
  const bucket = `site:${ip}`;
  if (((await recentFailures(bucket)) ?? 0) >= MAX_FAILS_PER_IP) {
    return { error: "Too many tries. Wait 15 minutes and try again.", tries: prev.tries + 1 };
  }

  const attempt = String(formData.get("password") ?? "");
  if (!(await passwordMatches(attempt, password))) {
    if (process.env.DATABASE_URL) {
      const sql = await db();
      await sql`insert into sig_login_failures (bucket) values (${bucket})`;
    }
    // Slow down guessing a little.
    await new Promise((resolve) => setTimeout(resolve, 600));
    return { error: "That password isn't right.", tries: prev.tries + 1 };
  }

  (await cookies()).set(AUTH_COOKIE, await newSessionToken(password), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  });
  const next = String(formData.get("next") ?? "");
  redirect(/^\/(?!\/)[\w\-/]*$/.test(next) ? next : "/");
}

export async function logout() {
  (await cookies()).delete(AUTH_COOKIE);
  redirect("/login");
}
