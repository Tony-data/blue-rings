/**
 * Phone pings. Telegram: each person links their own chat (Settings → Link Telegram) and gets their own message
 * with Approve / Skip; a tap decides for the person who tapped, nobody else. Pushover (optional, per person):
 * fast moves at emergency priority, which rings through Do Not Disturb until acknowledged.
 */
import { createHmac } from "node:crypto";
import { db, getSetting } from "./db";
import type { Ping, Reason } from "./pings";

const LABEL: Record<string, string> = {
  good: "Looks good",
  bad: "Looks bad",
  neutral: "Mixed",
  exit: "Exit",
  move: "Fast move",
  thin: "Too thin",
};

/** The bot token: TELEGRAM_BOT_TOKEN in Vercel, or the one saved on the Settings page. */
export async function botToken(): Promise<string | null> {
  return process.env.TELEGRAM_BOT_TOKEN || (await getSetting("telegram_bot_token"));
}

export async function pushoverToken(): Promise<string | null> {
  return process.env.PUSHOVER_TOKEN || (await getSetting("pushover_token"));
}

export async function telegramConfigured() {
  return !!(await botToken());
}

/** Telegram sends this with every webhook call; derived from the bot token so there's one less secret to keep. */
export async function webhookSecret(): Promise<string> {
  return createHmac("sha256", (await botToken()) ?? "").update("blue-rings:webhook").digest("hex");
}

export async function telegram(method: string, body: Record<string, unknown>, token?: string) {
  const res = await fetch(`https://api.telegram.org/bot${token ?? (await botToken())}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  return (await res.json()) as { ok: boolean; result?: { message_id: number }; description?: string };
}

function messageText(p: Pick<Ping, "grade" | "headline" | "body" | "url">, reasons: Reason[]) {
  const why = reasons.map(([sign, text]) => `\n${sign || "•"} ${text}`).join("");
  return `${LABEL[p.grade ?? ""] ?? "Ping"}: ${p.headline}\n${p.body}${why}\n${p.url}`;
}

export function buttons(pingId: number) {
  return {
    inline_keyboard: [
      [
        { text: "Approve", callback_data: `approved:${pingId}` },
        { text: "Skip", callback_data: `skipped:${pingId}` },
      ],
    ],
  };
}

/** A plain message to everyone who linked Telegram (auto-buy notes). Failures are logged, never thrown. */
/** A note about the account's money (fills, failed buys, auto-buy down): owners only, it's their account. */
export async function telegramAll(text: string) {
  if (!(await telegramConfigured())) return;
  const sql = await db();
  const users = (await sql`select telegram_chat_id from sig_users where telegram_chat_id is not null and is_admin`) as {
    telegram_chat_id: string;
  }[];
  await Promise.all(users.map((u) =>
    telegram("sendMessage", { chat_id: u.telegram_chat_id, text: text.slice(0, 4000), link_preview_options: { is_disabled: true } })
      .catch((err) => console.error("telegram send failed", err))));
}

/** Sends a new ping to everyone who linked a phone. Failures are logged, never thrown: the ping is stored either way. */
/**
 * `note` goes under the message (why it can't be approved, or that auto-buy is buying it). Approve/Skip buttons only
 * when `approvable`: a buy that passes every Waiting check right now and isn't already being bought.
 */
export async function sendPing(p: Pick<Ping, "id" | "kind" | "grade" | "headline" | "body" | "url" | "reasons" | "hold" | "side">,
  { note = p.hold, approvable = !p.hold && p.side !== "SELL" }: { note?: string | null; approvable?: boolean } = {}) {
  const sql = await db();
  const users = (await sql`select id, telegram_chat_id, pushover_user, is_admin from sig_users`) as {
    id: number;
    telegram_chat_id: string | null;
    pushover_user: string | null;
    is_admin: boolean;
  }[];
  const [tg, po] = await Promise.all([telegramConfigured(), pushoverToken()]);
  await Promise.all(
    users.map(async (u) => {
      if (p.side === "SELL" && u.is_admin) return; // owners get one exit message, for bets the account holds: exits.ts
      if (u.telegram_chat_id && tg) {
        const buttons_ = approvable && u.is_admin; // only an owner's Approve buys: others get the ping to read
        try {
          const r = await telegram("sendMessage", {
            chat_id: u.telegram_chat_id,
            text: (messageText(p, p.reasons) + (note ? `\n\n${note}` : "")).slice(0, 4000),
            ...(buttons_ ? { reply_markup: buttons(p.id) } : {}), // everything else: information only
            link_preview_options: { is_disabled: true },
          });
          if (r.ok && r.result) {
            await sql`insert into sig_tg_messages (ping_id, user_id, chat_id, message_id, closed)
                      values (${p.id}, ${u.id}, ${u.telegram_chat_id}, ${r.result.message_id}, ${!buttons_})
                      on conflict do nothing`;
          } else console.error("telegram send failed", r.description);
        } catch (err) {
          console.error("telegram send failed", err);
        }
      }
      if (u.pushover_user && p.kind === "move" && po) {
        try {
          await fetch("https://api.pushover.net/1/messages.json", {
            method: "POST",
            body: new URLSearchParams({
              token: po,
              user: u.pushover_user,
              title: p.headline.slice(0, 250),
              message: p.body.slice(0, 1000),
              url: p.url,
              priority: "2",
              retry: "60",
              expire: "1800",
              sound: "persistent",
            }),
            signal: AbortSignal.timeout(10_000),
          });
        } catch (err) {
          console.error("pushover send failed", err);
        }
      }
    }),
  );
}

/** After a decision (from anywhere), update that person's Telegram message so it can't be tapped again. */
export async function markMessageDecided(pingId: number, userId: number, status: string, who: string, note?: string) {
  await closeMessage(pingId, userId, note ?? (status === "approved" ? `✅ Approved by ${who}` : `Skipped by ${who}`));
}

/** Rewrites a ping's Telegram message for one person with `verdict` under it and no buttons. */
export async function closeMessage(pingId: number, userId: number, verdict: string) {
  if (!(await telegramConfigured())) return;
  const sql = await db();
  const rows = (await sql`
    update sig_tg_messages m set closed = true from sig_pings p
    where m.ping_id = ${pingId} and m.user_id = ${userId} and p.id = m.ping_id
    returning m.chat_id, m.message_id, p.grade, p.headline, p.body, p.url, p.reasons`) as Record<string, unknown>[];
  const m = rows[0];
  if (!m) return;
  await telegram("editMessageText", {
    chat_id: m.chat_id,
    message_id: m.message_id,
    text: `${messageText(m as Pick<Ping, "grade" | "headline" | "body" | "url">, m.reasons as Reason[])}\n\n${verdict}`.slice(0, 4096),
    link_preview_options: { is_disabled: true },
  }).catch((err) => console.error("telegram edit failed", err));
}
