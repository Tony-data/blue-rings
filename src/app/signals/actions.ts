"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireUser, signIn, signOut, startSession } from "@/lib/signals/auth";
import { hashPassword, newToken, sha256, verifyPassword } from "@/lib/signals/crypto";
import { db } from "@/lib/signals/db";
import { createKey, revokeKey } from "@/lib/signals/keys";
import { markMessageDecided, telegram, telegramConfigured, webhookSecret } from "@/lib/signals/phone";
import { decide, type Status } from "@/lib/signals/pings";

export type FormState = { error: string | null; message?: string | null; secret?: string | null; tries: number };

export async function loginAction(prev: FormState, form: FormData): Promise<FormState> {
  const r = await signIn(String(form.get("email") ?? ""), String(form.get("password") ?? ""));
  if (!r.ok) {
    await new Promise((resolve) => setTimeout(resolve, 400));
    return { error: r.error, tries: prev.tries + 1 };
  }
  redirect("/signals");
}

export async function logoutAction() {
  await signOut();
  redirect("/signals/login");
}

export async function logoutEverywhereAction() {
  await signOut(true);
  redirect("/signals/login");
}

export async function decideAction(pingId: number, status: Status) {
  const user = await requireUser();
  if (!Number.isInteger(pingId) || (status !== "approved" && status !== "skipped")) return;
  if (await decide(pingId, user.id, status, "website")) {
    await markMessageDecided(pingId, user.id, status, user.name);
  }
  refresh();
}

export async function changePasswordAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const current = String(form.get("current") ?? "");
  const next = String(form.get("next") ?? "");
  if (next.length < 12) return { error: "Use at least 12 characters.", tries: prev.tries + 1 };
  const sql = await db();
  const [row] = (await sql`select pw_hash from sig_users where id = ${user.id}`) as { pw_hash: string }[];
  if (!(await verifyPassword(current, row.pw_hash))) {
    return { error: "Your current password isn't right.", tries: prev.tries + 1 };
  }
  await sql`update sig_users set pw_hash = ${await hashPassword(next)} where id = ${user.id}`;
  await sql`delete from sig_sessions where user_id = ${user.id}`; // signs out every other device
  await startSession(user.id);
  return { error: null, message: "Password changed. Other devices are signed out.", tries: prev.tries };
}

export async function linkTelegramAction(prev: FormState): Promise<FormState> {
  const user = await requireUser();
  if (!telegramConfigured()) return { error: "The bot isn't set up yet (TELEGRAM_BOT_TOKEN).", tries: prev.tries + 1 };
  const me = await telegram("getMe", {});
  const username = (me as unknown as { result?: { username?: string } }).result?.username;
  if (!username) return { error: "Couldn't reach the Telegram bot.", tries: prev.tries + 1 };
  const code = newToken("tg").slice(3, 35);
  const sql = await db();
  await sql`delete from sig_tg_codes where user_id = ${user.id} or expires < now()`;
  await sql`insert into sig_tg_codes values (${sha256(code)}, ${user.id}, now() + interval '15 minutes')`;
  return { error: null, secret: `https://t.me/${username}?start=${code}`, tries: prev.tries };
}

export async function unlinkTelegramAction() {
  const user = await requireUser();
  const sql = await db();
  await sql`update sig_users set telegram_chat_id = null where id = ${user.id}`;
  refresh();
}

export async function pushoverAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const key = String(form.get("pushover") ?? "").trim();
  if (key && !/^[A-Za-z0-9]{30}$/.test(key)) return { error: "A Pushover user key is 30 letters and numbers.", tries: prev.tries + 1 };
  const sql = await db();
  await sql`update sig_users set pushover_user = ${key || null} where id = ${user.id}`;
  refresh();
  return { error: null, message: key ? "Saved. Fast moves will ring through Do Not Disturb." : "Pushover turned off.", tries: prev.tries };
}

export async function createKeyAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const kind = form.get("kind") === "watcher" ? "watcher" : "helper";
  if (kind === "watcher" && !user.isAdmin) return { error: "Only the owner can make a watcher key.", tries: prev.tries + 1 };
  const label = String(form.get("label") ?? "").trim().slice(0, 60) || (kind === "watcher" ? "Mac watcher" : "My computer");
  const secret = await createKey(user.id, kind, label);
  refresh();
  return { error: null, secret, tries: prev.tries };
}

export async function revokeKeyAction(id: string) {
  const user = await requireUser();
  await revokeKey(user.id, id);
  refresh();
}

export async function connectBotAction(prev: FormState): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only the owner can do this.", tries: prev.tries + 1 };
  if (!telegramConfigured()) return { error: "Add TELEGRAM_BOT_TOKEN in Vercel first.", tries: prev.tries + 1 };
  const host = (await headers()).get("host");
  const r = await telegram("setWebhook", {
    url: `https://${host}/api/telegram`,
    secret_token: webhookSecret(),
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
  return r.ok
    ? { error: null, message: `Bot connected to https://${host}/api/telegram`, tries: prev.tries }
    : { error: `Telegram said: ${r.description}`, tries: prev.tries + 1 };
}
