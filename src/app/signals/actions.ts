"use server";

import { autoBuy, saveAutoBuy } from "@/lib/signals/autobuy";
import { ring } from "@/lib/signals/bell";
import { refresh } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { requireUser, signIn, signOut, startSession } from "@/lib/signals/auth";
import { hashPassword, newToken, sha256, verifyPassword } from "@/lib/signals/crypto";
import { db, setSetting } from "@/lib/signals/db";
import { AUTH_COOKIE, isValidSession } from "@/lib/auth-token";
import { createKey, revokeKey } from "@/lib/signals/keys";
import { markMessageDecided, telegram, telegramConfigured, webhookSecret } from "@/lib/signals/phone";
import { decide, type Status } from "@/lib/signals/pings";
import { addWallet, removeWallet } from "@/lib/signals/wallets";
import { researchPing, researchReady } from "@/lib/signals/research";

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
  if (next !== String(form.get("confirm") ?? "")) return { error: "The two new passwords don't match.", tries: prev.tries + 1 };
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
  if (!(await telegramConfigured())) return { error: "The bot isn't set up yet.", tries: prev.tries + 1 };
  const me = await telegram("getMe", {});
  const username = (me as unknown as { result?: { username?: string } }).result?.username;
  if (!username) return { error: "Couldn't reach the Telegram bot.", tries: prev.tries + 1 };
  const code = newToken("tg").slice(3, 35);
  const sql = await db();
  await sql`delete from sig_tg_codes where user_id = ${user.id} or expires < now()`;
  await sql`insert into sig_tg_codes values (${sha256(code)}, ${user.id}, now() + interval '15 minutes')`;
  return { error: null, secret: `https://t.me/${username}?start=${code}`, tries: prev.tries };
}

/** Sends a test message to the signed-in person's own Telegram chat only. Nothing is stored or shown to anyone else. */
export async function testPingAction(prev: FormState): Promise<FormState> {
  const user = await requireUser();
  const sql = await db();
  const rows = (await sql`select telegram_chat_id from sig_users where id = ${user.id}`) as { telegram_chat_id: string | null }[];
  const chat = rows[0]?.telegram_chat_id;
  if (!chat) return { error: "Link Telegram first.", tries: prev.tries + 1 };
  const r = await telegram("sendMessage", { chat_id: chat, text: "Test ping from Blue Rings Signals. Pings will arrive here." });
  return r.ok ? { error: null, message: "Sent. Check Telegram.", tries: prev.tries } : { error: `Telegram said: ${r.description ?? "no"}`, tries: prev.tries + 1 };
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

/** Owner: save the Telegram bot token (from @BotFather) and point the bot at this site. Empty turns it off. */
export async function saveBotAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only the owner can do this.", tries: prev.tries + 1 };
  const token = String(form.get("token") ?? "").trim();
  if (!token) {
    await setSetting("telegram_bot_token", null);
    refresh();
    return { error: null, message: "Bot removed.", tries: prev.tries };
  }
  if (!/^\d{5,15}:[A-Za-z0-9_-]{30,60}$/.test(token)) {
    return { error: "That doesn't look like a bot token. It looks like 123456789:ABC… (from @BotFather).", tries: prev.tries + 1 };
  }
  const me = (await telegram("getMe", {}, token)) as unknown as { ok: boolean; result?: { username?: string } };
  if (!me.ok) return { error: "Telegram didn't accept that token.", tries: prev.tries + 1 };
  await setSetting("telegram_bot_token", token);
  const host = (await headers()).get("host");
  const r = await telegram("setWebhook", {
    url: `https://${host}/api/telegram`,
    secret_token: await webhookSecret(),
    allowed_updates: ["message", "callback_query"],
    drop_pending_updates: true,
  });
  refresh();
  return r.ok
    ? { error: null, message: `Connected @${me.result?.username}. Now press “Make my link” above.`, tries: prev.tries }
    : { error: `Saved, but Telegram said: ${r.description}`, tries: prev.tries + 1 };
}

/** Owner: the Pushover application token (pushover.net → Create an Application). Empty turns it off. */
export async function savePushoverAppAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only the owner can do this.", tries: prev.tries + 1 };
  const token = String(form.get("token") ?? "").trim();
  if (token && !/^[A-Za-z0-9]{30}$/.test(token)) return { error: "A Pushover app token is 30 letters and numbers.", tries: prev.tries + 1 };
  await setSetting("pushover_token", token || null);
  refresh();
  return { error: null, message: token ? "Saved." : "Pushover turned off.", tries: prev.tries };
}

/** Owner: ask the Mac watcher to pull main and restart (it picks this up from its next heartbeat reply). */
export async function restartWatcherAction(prev: FormState): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only an owner can do this.", tries: prev.tries + 1 };
  await setSetting("restart_request", String(Date.now() / 1000));
  ring();
  refresh();
  return {
    error: null,
    message: "Sent. The Mac picks it up within ~10 seconds, checks the new code and restarts; refresh in a minute.",
    tries: prev.tries,
  };
}

/** Owner: buy pings that pass every check with no tap (lib/signals/autobuy.ts), up to a daily cap in dollars. */
export async function autoBuyAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only an owner can do this.", tries: prev.tries + 1 };
  const cap = Number(form.get("cap"));
  if (!Number.isFinite(cap) || cap < 0 || cap > 100_000) return { error: "The daily cap is a dollar amount.", tries: prev.tries + 1 };
  const on = form.get("on") === "on";
  const was = await autoBuy();
  await saveAutoBuy({ on, cap, since: on && !was.on ? Date.now() / 1000 : was.since });
  refresh();
  return { error: null, message: on ? `On: up to $${cap} a day without a tap.` : "Off: only Telegram Approve buys.", tries: prev.tries };
}

/** Owner: make another account an owner too (same powers as you). */
export async function makeOwnerAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only an owner can do this.", tries: prev.tries + 1 };
  const id = Number(form.get("id"));
  const sql = await db();
  const rows = (await sql`update sig_users set is_admin = true where id = ${id} returning name`) as { name: string }[];
  if (!rows[0]) return { error: "That account doesn't exist.", tries: prev.tries + 1 };
  refresh();
  return { error: null, message: `${rows[0].name} is now an owner.`, tries: prev.tries };
}

/** Owner: one code that connects this Mac (watcher + approve helper). Paste it into the Mac dashboard. */
export async function macCodeAction(prev: FormState): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only the owner can do this.", tries: prev.tries + 1 };
  const host = (await headers()).get("host");
  const watcher = await createKey(user.id, "watcher", "Mac watcher");
  const helper = await createKey(user.id, "helper", "Mac helper");
  refresh();
  return { error: null, secret: `BLUERINGS https://${host} ${watcher} ${helper}`, tries: prev.tries };
}

/** Owner: an invite link for another person (valid 7 days, works once). They choose their own password. */
export async function inviteAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  if (!user.isAdmin) return { error: "Only the owner can invite people.", tries: prev.tries + 1 };
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const name = String(form.get("name") ?? "").trim().slice(0, 60);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return { error: "Add their name and email.", tries: prev.tries + 1 };
  const sql = await db();
  if ((await sql`select 1 from sig_users where email = ${email}`).length) return { error: "That email already has an account.", tries: prev.tries + 1 };
  const token = newToken("inv");
  await sql`delete from sig_invites where email = ${email} or expires < now()`;
  await sql`insert into sig_invites values (${sha256(token)}, ${email}, ${name}, now() + interval '7 days')`;
  const host = (await headers()).get("host");
  return { error: null, secret: `https://${host}/signals/invite?t=${token}`, tries: prev.tries };
}

async function createAccount(email: string, name: string, password: string, isAdmin: boolean) {
  const sql = await db();
  const [row] = (await sql`insert into sig_users (email, name, pw_hash, is_admin)
    values (${email}, ${name}, ${await hashPassword(password)}, ${isAdmin}) returning id`) as { id: number }[];
  await startSession(row.id);
}

/** First account (the owner). Only while there are no accounts, and only for someone who knows the site password. */
export async function setupAction(prev: FormState, form: FormData): Promise<FormState> {
  const sitePassword = process.env.SITE_PASSWORD;
  const cookie = (await cookies()).get(AUTH_COOKIE)?.value;
  if (!sitePassword || !cookie || !(await isValidSession(cookie, sitePassword))) {
    return { error: "Sign in to the site with its password first.", tries: prev.tries + 1 };
  }
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const name = String(form.get("name") ?? "").trim().slice(0, 60);
  const password = String(form.get("password") ?? "");
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !name) return { error: "Add your name and email.", tries: prev.tries + 1 };
  if (password.length < 12) return { error: "Use a password of at least 12 characters.", tries: prev.tries + 1 };
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords don't match.", tries: prev.tries + 1 };
  const sql = await db();
  const [{ n }] = (await sql`select count(*)::int as n from sig_users`) as { n: number }[];
  if (n > 0) return { error: "Setup is already done. Sign in instead.", tries: prev.tries + 1 };
  await createAccount(email, name, password, true);
  redirect("/signals/settings");
}

/** Someone accepting an invite: sets their own password. */
export async function acceptInviteAction(prev: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("t") ?? "");
  const password = String(form.get("password") ?? "");
  if (password.length < 12) return { error: "Use a password of at least 12 characters.", tries: prev.tries + 1 };
  if (password !== String(form.get("confirm") ?? "")) return { error: "The two passwords don't match.", tries: prev.tries + 1 };
  const sql = await db();
  const rows = (await sql`delete from sig_invites where token_hash = ${sha256(token)} and expires > now()
                          returning email, name`) as { email: string; name: string }[];
  if (!rows[0]) return { error: "This invite has expired or was already used. Ask for a new one.", tries: prev.tries + 1 };
  await createAccount(rows[0].email, rows[0].name, password, false);
  redirect("/signals/settings");
}

/** Approves a pairing request: makes this person's helper key (and, for the owner, the watcher key) for that computer. */
export async function approvePairAction(id: string, prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  const sql = await db();
  const code = String(form.get("code") ?? "").replace(/\D/g, "");
  if (prev.tries >= 5) return { error: "Too many wrong codes. Press Connect on the computer again.", tries: prev.tries + 1 };
  // the code is only on the computer that asked: typing it proves this is your computer, not a link someone sent you.
  // Matching it also claims the request (code cleared), so a second click can't make a second set of keys.
  const rows = (await sql`update sig_pairs set code = '' where id = ${id} and expires > now() and payload is null
                            and code <> '' and code = ${code} returning 1`) as unknown[];
  if (!rows.length) return { error: "That code doesn't match the one on your computer (or the request expired).", tries: prev.tries + 1 };
  const host = (await headers()).get("host");
  const payload = {
    url: `https://${host}`,
    helper: await createKey(user.id, "helper", "Paired computer"),
    watcher: user.isAdmin ? await createKey(user.id, "watcher", "Paired Mac watcher") : null,
  };
  await sql`update sig_pairs set payload = ${JSON.stringify(payload)} where id = ${id} and payload is null`;
  return { error: null, message: "Approved. The computer is connecting now; you can close this page.", tries: prev.tries };
}

export async function addWalletAction(prev: FormState, form: FormData): Promise<FormState> {
  const user = await requireUser();
  // owners only: auto-buy copies these wallets' trades with the shared account's money
  if (!user.isAdmin) return { error: "Only owners can change the watched wallets.", tries: prev.tries + 1 };
  const error = await addWallet(String(form.get("who") ?? ""), user.name);
  if (error) return { error, tries: prev.tries + 1 };
  refresh();
  return { error: null, message: "Added. Your Mac looks it up within about 20 seconds.", tries: prev.tries + 1 };
}

export async function removeWalletAction(id: number) {
  const user = await requireUser();
  if (!user.isAdmin || !Number.isInteger(id)) return;
  await removeWallet(id);
  refresh();
}

/** "Research this" on a ping: writes a brief for its market in the background (reuses one under 6 hours old). */
export async function researchAction(pingId: number) {
  await requireUser();
  if (!Number.isInteger(pingId) || !researchReady()) return;
  after(() => researchPing(pingId, true));
}
