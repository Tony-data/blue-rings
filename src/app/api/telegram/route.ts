/**
 * Telegram webhook: Approve / Skip taps and "/start <code>" to link a person's chat. Telegram signs each call with
 * the secret set at registration (Settings → Connect the bot); anything without it is ignored.
 */
import { timingSafeEqual } from "node:crypto";
import { db, getSetting } from "@/lib/signals/db";
import type { Watchers } from "@/app/api/signals/heartbeat/route";
import { sha256 } from "@/lib/signals/crypto";
import { decide, pingById, whyNotNow } from "@/lib/signals/pings";
import { stakeFor } from "@/lib/signals/prices";
import { markMessageDecided, telegram, telegramConfigured, webhookSecret } from "@/lib/signals/phone";

type Update = {
  message?: { chat: { id: number; type: string }; text?: string };
  callback_query?: { id: string; from: { id: number }; data?: string };
};

async function signed(request: Request) {
  if (!(await telegramConfigured())) return false;
  const got = Buffer.from(request.headers.get("x-telegram-bot-api-secret-token") ?? "");
  const want = Buffer.from(await webhookSecret());
  return got.length === want.length && timingSafeEqual(got, want);
}

export async function POST(request: Request) {
  if (!(await signed(request))) return new Response("forbidden", { status: 403 });
  const u = (await request.json().catch(() => ({}))) as Update;
  const sql = await db();

  const msg = u.message;
  if (msg?.text?.startsWith("/start") && msg.chat.type === "private") {
    const code = msg.text.split(/\s+/)[1] ?? "";
    const rows = (await sql`
      delete from sig_tg_codes where code_hash = ${sha256(code)} and expires > now() returning user_id`) as { user_id: number }[];
    if (!rows[0]) {
      await telegram("sendMessage", { chat_id: msg.chat.id, text: "That link has expired. Make a new one in Signals → Settings." });
    } else {
      await sql`update sig_users set telegram_chat_id = null where telegram_chat_id = ${msg.chat.id}`;
      const [user] = (await sql`update sig_users set telegram_chat_id = ${msg.chat.id} where id = ${rows[0].user_id}
                               returning name`) as { name: string }[];
      await telegram("sendMessage", { chat_id: msg.chat.id, text: `Linked to ${user.name}. Pings will arrive here.` });
    }
    return Response.json({ ok: true });
  }

  const q = u.callback_query;
  const m = /^(approved|skipped):(\d+)$/.exec(q?.data ?? "");
  if (q && m) {
    const [user] = (await sql`select id, name, is_admin from sig_users where telegram_chat_id = ${q.from.id}`) as {
      id: number;
      name: string;
      is_admin: boolean;
    }[];
    let text = "This chat isn't linked to a Signals account.";
    if (user) {
      const status = m[1] as "approved" | "skipped";
      const why = status === "approved" ? await whyNotNow(Number(m[2])) : null;
      if (why) {
        // fails a Waiting check now (sold out, moved, past its end…): no decision, no buy; the ping stays in Missed
        await markMessageDecided(Number(m[2]), user.id, status, user.name, `⛔ Not bought: ${why}`);
        await telegram("answerCallbackQuery", { callback_query_id: q.id, text: `Not bought: ${why}`.slice(0, 200) });
        return Response.json({ ok: true });
      }
      // an order already there (auto-buy got it, or the other person approved first): say that, don't promise a new buy
      const [prior] = (await sql`select status, via from sig_orders where ping_id = ${Number(m[2])}`) as
        { status: string; via: string | null }[];
      const first = await decide(Number(m[2]), user.id, status, "telegram");
      // only a watcher with the Polymarket key buys; say so plainly when none is live (orders expire after 15 min)
      const watchers: Watchers = JSON.parse((await getSetting("watchers")) ?? "{}");
      const buyer = Object.values(watchers).some((w) => w.autobuy && Date.now() / 1000 - w.at < 120);
      const pg = await pingById(Number(m[2]));
      const stake = stakeFor(pg?.price ?? null, pg?.wallets ?? null);
      const approved = !user.is_admin ? "Approved for you (only owners' approvals buy)"
        : prior
        ? `Approved: ${prior.via === "auto" ? "auto-buy" : "an earlier approval"} ${
            prior.status === "filled" ? "already bought it" : prior.status === "failed" ? "already tried and it didn't go through" : "is already buying it"}`
        : buyer ? `Approved: buying $${stake}`
        : "Approved and queued, but no buying computer is on: it buys only if one is back within 15 minutes";
      // auto-buy records the owners' decision itself, so "first" is false there: still say what auto-buy did
      text = status === "approved" && (first || prior?.via === "auto") ? approved : first ? "Skipped" : "You already decided this one";
      if (first) await markMessageDecided(Number(m[2]), user.id, status, user.name);
    }
    await telegram("answerCallbackQuery", { callback_query_id: q.id, text });
  }
  return Response.json({ ok: true });
}
