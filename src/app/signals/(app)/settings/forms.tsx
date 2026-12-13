"use client";

import { useActionState } from "react";
import type { User } from "@/lib/signals/auth";
import {
  changePasswordAction,
  connectBotAction,
  createKeyAction,
  linkTelegramAction,
  logoutEverywhereAction,
  pushoverAction,
  revokeKeyAction,
  unlinkTelegramAction,
  type FormState,
} from "../../actions";

const initial: FormState = { error: null, tries: 0 };
type Key = { id: string; kind: string; label: string; created: string; last_used: string | null };

const input = "mt-2 block h-11 w-full border border-line bg-surface px-3 text-ink outline-none focus:border-blue";
const solid = "rounded-full bg-blue px-5 py-2 text-sm font-medium text-white hover:bg-blue-deep disabled:opacity-60";
const outline = "rounded-full border border-line px-5 py-2 text-sm hover:border-ink";

function Note({ s }: { s: FormState }) {
  return (
    <p role="status" className={`mt-3 min-h-5 text-sm ${s.error ? "text-[#B3261E]" : "text-blue"}`}>
      {s.error ?? s.message ?? ""}
    </p>
  );
}

function Block({ index, title, children }: { index: string; title: string; children: React.ReactNode }) {
  return (
    <section className="border-t border-line py-8">
      <p className="eyebrow text-blue">{index}</p>
      <h2 className="display mt-2 text-3xl leading-none">{title}</h2>
      <div className="mt-4 text-ink-2">{children}</div>
    </section>
  );
}

export function SettingsForms({ user, bot, pushoverApp, keys }: { user: User; bot: boolean; pushoverApp: boolean; keys: Key[] }) {
  const [tg, linkTg, tgPending] = useActionState(linkTelegramAction, initial);
  const [po, savePo] = useActionState(pushoverAction, initial);
  const [key, makeKey] = useActionState(createKeyAction, initial);
  const [pw, changePw] = useActionState(changePasswordAction, initial);
  const [hook, connect] = useActionState(connectBotAction, initial);

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 sm:px-8">
      <h1 className="display py-12 text-[clamp(2.5rem,5vw,4rem)] leading-none">Settings</h1>

      <Block index="01 / Phone" title="Telegram">
        {user.telegramLinked ? (
          <div className="flex flex-wrap items-center gap-4">
            <p>Linked. Pings arrive in your own chat with the bot; your taps decide only for you.</p>
            <form action={unlinkTelegramAction}><button className={outline}>Unlink</button></form>
          </div>
        ) : !bot ? (
          <p>The Telegram bot isn&apos;t set up yet.</p>
        ) : (
          <>
            <p>Open the link on your phone and press Start. It works once, for 15 minutes.</p>
            <form action={linkTg} className="mt-4">
              <button className={solid} disabled={tgPending}>Make my link</button>
            </form>
            {tg.secret && <a className="mt-3 block break-all text-blue underline" href={tg.secret}>{tg.secret}</a>}
            <Note s={tg} />
          </>
        )}
      </Block>

      <Block index="02 / Wake-up" title="Pushover">
        {!pushoverApp ? (
          <p>Not set up on the site yet (PUSHOVER_TOKEN). Telegram pings still arrive.</p>
        ) : (
          <>
            <p>For fast moves at night: Pushover rings through Do Not Disturb until you acknowledge it.
              Install Pushover, then paste your user key from its dashboard.</p>
            <form action={savePo} className="mt-4 flex flex-wrap items-end gap-3">
              <label className="flex-1">
                <span className="eyebrow text-muted">User key {user.pushover ? "(saved; leave empty to turn off)" : ""}</span>
                <input name="pushover" className={input} autoComplete="off" spellCheck={false} />
              </label>
              <button className={solid}>Save</button>
            </form>
            <Note s={po} />
          </>
        )}
      </Block>

      <Block index="03 / Your computer" title="Keys">
        <p>A <b>helper key</b> lets the approve helper on your computer pick up your approvals and open them there.
          It sees only your queue. {user.isAdmin && <>A <b>watcher key</b> lets the Mac watcher add pings.</>}
          Each key is shown once: copy it straight into the helper&apos;s settings file.</p>
        <form action={makeKey} className="mt-4 flex flex-wrap items-end gap-3">
          <label className="flex-1">
            <span className="eyebrow text-muted">Name</span>
            <input name="label" placeholder="e.g. Windows PC" className={input} maxLength={60} />
          </label>
          <select name="kind" className="h-11 border border-line bg-surface px-3">
            <option value="helper">Helper</option>
            {user.isAdmin && <option value="watcher">Watcher</option>}
          </select>
          <button className={solid}>Make key</button>
        </form>
        {key.secret && (
          <div className="mt-4 bg-ink p-4 text-on-ink">
            <p className="eyebrow text-on-ink-muted">Copy now. It won&apos;t be shown again.</p>
            <code className="mt-2 block break-all font-mono text-sm text-white">{key.secret}</code>
          </div>
        )}
        <Note s={key} />
        <ul className="mt-2">
          {keys.map((k) => (
            <li key={k.id} className="flex flex-wrap items-center gap-3 border-b border-line py-3 text-sm">
              <span className="eyebrow text-blue">{k.kind}</span>
              <span className="flex-1">{k.label}</span>
              <span className="text-muted">
                {k.last_used ? `used ${new Date(k.last_used).toLocaleString()}` : "never used"}
              </span>
              <form action={revokeKeyAction.bind(null, k.id)}><button className={outline}>Revoke</button></form>
            </li>
          ))}
        </ul>
      </Block>

      <Block index="04 / Account" title="Password">
        <form action={changePw} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
          <input type="hidden" name="username" value={user.email} autoComplete="username" />
          <label><span className="eyebrow text-muted">Current</span>
            <input name="current" type="password" required autoComplete="current-password" className={input} /></label>
          <label><span className="eyebrow text-muted">New (12+ characters)</span>
            <input name="next" type="password" required minLength={12} autoComplete="new-password" className={input} /></label>
          <button className={solid}>Change</button>
        </form>
        <Note s={pw} />
        <form action={logoutEverywhereAction} className="mt-2">
          <button className={outline}>Sign out on every device</button>
        </form>
      </Block>

      {user.isAdmin && (
        <Block index="05 / Owner" title="Telegram bot">
          <p>After adding TELEGRAM_BOT_TOKEN in Vercel and redeploying, connect the bot to this site once.</p>
          <form action={connect} className="mt-4"><button className={solid} disabled={!bot}>Connect the bot</button></form>
          <Note s={hook} />
        </Block>
      )}
    </div>
  );
}
