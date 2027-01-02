"use client";

import { useActionState } from "react";
import type { User } from "@/lib/signals/auth";
import type { Heartbeat } from "@/app/api/signals/heartbeat/route";
import { stakeFor, TOP_STAKE, whyFailed } from "@/lib/signals/prices";
import {
  changePasswordAction,
  createKeyAction,
  inviteAction,
  macCodeAction,
  makeOwnerAction,
  restartWatcherAction,
  autoBuyAction,
  saveBotAction,
  savePushoverAppAction,
  linkTelegramAction,
  testPingAction,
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
    <p role="status" className={`mt-3 min-h-5 text-sm ${s.error ? "text-red" : "text-blue"}`}>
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

export type Person = { id: number; name: string; email: string; is_admin: boolean };
export type Fills = { n: number; usd: number; over: number; auto: number };
export type Failure = { id: number; at: number; via: string; error: string | null; wallets: string | null; outcome: string | null;
  title: string | null; url: string; price: number | null; last: number | null; waited: boolean | null; ask: number | null };
export type Speed = { here: number | null; seen: number | null; placed: number | null; filled: number | null; n: number };
type Auto = { on: boolean; cap: number; spent: number; worth: number | null; fills: Fills | null; failed: Failure[];
  sweep: { at: number; error: string | null } | null; speed: Speed | null } | null;
const secs = (x: number | null) => (x === null ? "?" : `${x.toFixed(x < 10 ? 1 : 0)}s`);

type Watcher = { beats: (Heartbeat & { live: boolean })[]; requested: number | null } | null;

const at = (s: number) => new Date(s * 1000).toLocaleString(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });

export function SettingsForms({ user, bot, pushoverApp, keys, watcher, people, auto }: {
  user: User; bot: boolean; pushoverApp: boolean; keys: Key[]; watcher: Watcher; people: Person[]; auto: Auto;
}) {
  const [owner, makeOwner, ownerPending] = useActionState(makeOwnerAction, initial);
  const [restart, sendRestart, restartPending] = useActionState(restartWatcherAction, initial);
  const [ab, saveAb, abPending] = useActionState(autoBuyAction, initial);
  const [tg, linkTg, tgPending] = useActionState(linkTelegramAction, initial);
  const [test, sendTest, testPending] = useActionState(testPingAction, initial);
  const [po, savePo] = useActionState(pushoverAction, initial);
  const [key, makeKey] = useActionState(createKeyAction, initial);
  const [pw, changePw] = useActionState(changePasswordAction, initial);
  const [bot2, saveBot] = useActionState(saveBotAction, initial);
  const [poApp, savePoApp] = useActionState(savePushoverAppAction, initial);
  const [mac, makeMac, macPending] = useActionState(macCodeAction, initial);
  const [inv, invite] = useActionState(inviteAction, initial);

  return (
    <div className="mx-auto max-w-3xl px-5 pb-24 sm:px-8">
      <h1 className="display py-12 text-[clamp(2.5rem,5vw,4rem)] leading-none">Settings</h1>

      <Block index="01 / Phone" title="Telegram">
        {user.telegramLinked ? (
          <div className="flex flex-wrap items-center gap-4">
            <p>Linked. Pings arrive in your own chat with the bot; your taps decide only for you.</p>
            <form action={sendTest}><button className={solid} disabled={testPending}>Send test ping</button></form>
            <form action={unlinkTelegramAction}><button className={outline}>Unlink</button></form>
            <Note s={test} />
          </div>
        ) : !bot ? (
          <p>The Telegram bot isn&apos;t set up yet{user.isAdmin ? ": paste its token below under Owner." : "."}</p>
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
          <p>Not set up yet{user.isAdmin ? ": add the app token below under Owner" : ""}. Telegram pings still arrive.</p>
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
        <form action={changePw} className="grid gap-3 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
          <input type="hidden" name="username" value={user.email} autoComplete="username" />
          <label><span className="eyebrow text-muted">Current</span>
            <input name="current" type="password" required autoComplete="current-password" className={input} /></label>
          <label><span className="eyebrow text-muted">New (12+ characters)</span>
            <input name="next" type="password" required minLength={12} autoComplete="new-password" className={input} /></label>
          <label><span className="eyebrow text-muted">New again</span>
            <input name="confirm" type="password" required minLength={12} autoComplete="new-password" className={input} /></label>
          <button className={solid}>Change</button>
        </form>
        <Note s={pw} />
        <form action={logoutEverywhereAction} className="mt-2">
          <button className={outline}>Sign out on every device</button>
        </form>
      </Block>

      {user.isAdmin && (
        <>
          <Block index="05 / Owner" title="Watcher">
            {!watcher?.beats.length && (
              <p>No watcher has reported its version yet: run the service install once on each computer to turn this on.</p>
            )}
            {watcher?.beats.map((b) => (
              <div key={b.host ?? "watcher"} className="mt-2">
                <p>
                  <b>{b.host ?? "Watcher"}</b>{" "}
                  <span className={b.live ? "text-blue" : "text-red"}>
                    {b.live ? "live" : `last seen ${at(b.at)}`}
                  </span>
                  {b.version && <>{" · running "}
                    <a className="text-blue underline" target="_blank" rel="noreferrer"
                      href={`https://github.com/Tony-data/Polymarket-Tools/commit/${b.version}`}>{b.version}</a></>}
                  {b.started && <>, started {at(b.started)}</>}
                  {" · "}{b.autobuy ? <span className="text-blue">buys approved pings</span>
                    : b.autobuy === false ? "watch only (no Polymarket key)" : "update it to see if it can buy"}
                  {b.autobuy && b.blocked === "" && <>{" · "}{/restricted in your region/i.test(b.autobuyError ?? "")
                    ? <span className="text-red">Polymarket refused the last buy because of where it is</span>
                    : <span className="text-blue">Polymarket takes bets from there</span>}</>}
                  {b.autobuy && b.blocked && <>{" · "}<span className="text-red">Polymarket takes no new bets from there ({b.blocked})</span></>}
                </p>
                {watcher.requested && (!b.started || watcher.requested > b.started) && !b.updateError && (
                  <p className="text-muted">Restart requested {at(watcher.requested)}: waiting for this computer.</p>
                )}
                {b.updateError && <p className="text-red">Last update failed: {b.updateError}</p>}
                {b.autobuy && b.autobuyError && <p className="text-red">Last auto-buy problem: {b.autobuyError}</p>}
              </div>
            ))}
            <p className="mt-3 text-sm text-muted">
              Pulls the latest Polymarket-Tools <b>main</b> on every watcher, checks it (it starts, tests pass) and restarts on it.
              If the check fails it stays on the code it was running.
            </p>
            <form action={sendRestart} className="mt-4">
              <button className={solid} disabled={restartPending}>{restartPending ? "Sending…" : "Update & restart watcher"}</button>
            </form>
            <Note s={restart} />
          </Block>

          <Block index="05 / Owner" title="Auto-buy">
            <p>
              Every bet costs ${TOP_STAKE}, whichever wallet it copies, and less once cash + open bets are worth under about $855.
              Telegram Approve always buys. With this on, a ping that passes every Waiting check is bought the moment it arrives,
              without a tap; its Telegram message says “🤖 Auto-buying”. One outcome is auto-bought at most three
              times, once per wallet. The cap counts auto-buys over the last 24 hours; past it, pings wait for Approve.
            </p>
            <form action={saveAb} className="mt-4 flex flex-wrap items-end gap-4">
              <label className="flex items-center gap-2">
                <input type="checkbox" name="on" defaultChecked={auto?.on} className="size-5" />
                <span>Buy without a tap</span>
              </label>
              <label>
                <span className="eyebrow text-muted">Daily cap ($)</span>
                <input name="cap" type="number" min={0} step={1} defaultValue={auto?.cap ?? 300} className={input} />
              </label>
              <button className={solid} disabled={abPending}>{abPending ? "Saving…" : "Save"}</button>
            </form>
            <Note s={ab} />
            {auto && (
              <p className="text-sm text-muted">
                {`A bet is $${stakeFor(auto.worth)} now: ${auto.worth === null ? "what the account is worth hasn't been read for a day" : `the account is worth $${auto.worth.toFixed(0)}`}. `}
                {auto.on ? `Auto-bought $${auto.spent.toFixed(2)} of $${auto.cap} in the last 24 hours. ` : ""}
                {auto.fills?.n
                  ? `Real buys so far: ${auto.fills.n} (${auto.fills.auto} without a tap), $${auto.fills.usd.toFixed(2)} spent, ` +
                    `filled on average ${(auto.fills.over * 100).toFixed(1)}¢ ${auto.fills.over >= 0 ? "above" : "below"} the ping price. `
                  : "No real buys yet. "}
                {auto.failed.length ? `${auto.failed.length} didn't go through.` : ""}
              </p>
            )}
            {!!auto?.failed.length && (
              <details className="text-sm">
                <summary className="cursor-pointer text-blue">Why each one didn&apos;t go through</summary>
                <ul className="mt-2 divide-y divide-line">
                  {auto.failed.map((f) => (
                    <li key={f.id} className="py-2">
                      <a href={f.url} target="_blank" rel="noreferrer" className="hover:text-blue">{f.outcome} · {f.title}</a>
                      <p className="text-muted">
                        {at(f.at)} · {f.wallets}{f.price === null ? "" : ` at ${(f.price * 100).toFixed(1)}¢`} · {f.via === "auto" ? "auto-buy" : "approved by tap"}
                      </p>
                      <p>{whyFailed(f.error, f.price, f.ask, f.waited, f.wallets, f.last)}</p>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {auto?.speed && (
              <p className="text-sm text-muted">
                {auto.speed.n
                  ? `Speed, last ${auto.speed.n} auto-buys, medians after the wallet's trade: ping here ${secs(auto.speed.here)}, ` +
                    `buyer saw the trade ${secs(auto.speed.seen)}, order sent ${secs(auto.speed.placed)}, fill reported ${secs(auto.speed.filled)}.`
                  : "No timed auto-buys yet."}
              </p>
            )}
            {auto && (
              <p className={`text-sm ${auto.sweep?.error ? "text-red" : "text-muted"}`}>
                {auto.sweep
                  ? `Checks (expire old Telegram buttons, stuck orders, offline alerts) last ran ${at(auto.sweep.at)}` +
                    (auto.sweep.error ? `: failed, ${auto.sweep.error}` : ".")
                  : "Checks (expire old Telegram buttons, stuck orders, offline alerts) haven't run yet."}
              </p>
            )}
          </Block>

          <Block index="05 / Owner" title="Telegram bot">
            <ol className="list-decimal space-y-1 pl-5">
              <li>On your phone, open <a className="text-blue underline" href="https://t.me/BotFather" target="_blank" rel="noreferrer">@BotFather</a> in Telegram and press Start.</li>
              <li>Send <b>/newbot</b>, then any name, then a username ending in “bot”.</li>
              <li>It replies with a token (looks like 123456789:ABC…). Copy it and paste it here.</li>
            </ol>
            <form action={saveBot} className="mt-4 flex flex-wrap items-end gap-3">
              <label className="flex-1">
                <span className="eyebrow text-muted">Bot token {bot ? "(connected; paste a new one to replace)" : ""}</span>
                <input name="token" className={input} autoComplete="off" spellCheck={false} />
              </label>
              <button className={solid}>Save</button>
            </form>
            <Note s={bot2} />
          </Block>

          <Block index="06 / Owner" title="Connect your Mac">
            <p>Makes one code. Copy it, open <a className="text-blue underline" href="http://localhost:3000" target="_blank" rel="noreferrer">your Mac dashboard</a>,
              and paste it into “Connect to blueringspm.com”. Your Mac then sends pings here and opens your approvals.</p>
            <form action={makeMac} className="mt-4"><button className={solid} disabled={macPending}>Make Mac code</button></form>
            {mac.secret && (
              <div className="mt-4 bg-ink p-4 text-on-ink">
                <p className="eyebrow text-on-ink-muted">Copy all of it. It won&apos;t be shown again.</p>
                <code className="mt-2 block break-all font-mono text-sm text-white">{mac.secret}</code>
              </div>
            )}
            <Note s={mac} />
          </Block>

          <Block index="07 / Owner" title="Add a person">
            <p>Makes an invite link (works once, for 7 days). Send it to them; they choose their own password.</p>
            <form action={invite} className="mt-4 grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
              <label><span className="eyebrow text-muted">Name</span><input name="name" required maxLength={60} className={input} /></label>
              <label><span className="eyebrow text-muted">Email</span><input name="email" type="email" required className={input} /></label>
              <button className={solid}>Make invite</button>
            </form>
            {inv.secret && <a className="mt-3 block break-all text-blue underline" href={inv.secret}>{inv.secret}</a>}
            <Note s={inv} />
          </Block>

          <Block index="07 / Owner" title="People">
            <p>Owners can do everything on this page, including updating the watcher.</p>
            <ul className="mt-4 divide-y divide-line border-y border-line">
              {people.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <span><b className="text-ink">{p.name}</b> <span className="text-muted">{p.email}</span></span>
                  {p.is_admin ? (
                    <span className="eyebrow text-blue">Owner</span>
                  ) : (
                    <form action={makeOwner}>
                      <input type="hidden" name="id" value={p.id} />
                      <button className={outline} disabled={ownerPending}>Make owner</button>
                    </form>
                  )}
                </li>
              ))}
            </ul>
            <Note s={owner} />
          </Block>

          <Block index="08 / Owner" title="Pushover app (optional)">
            <p>Only if you want fast moves to ring through Do Not Disturb: on pushover.net, “Create an Application”, then paste its token.</p>
            <form action={savePoApp} className="mt-4 flex flex-wrap items-end gap-3">
              <label className="flex-1"><span className="eyebrow text-muted">App token {pushoverApp ? "(saved)" : ""}</span>
                <input name="token" className={input} autoComplete="off" spellCheck={false} /></label>
              <button className={solid}>Save</button>
            </form>
            <Note s={poApp} />
          </Block>
        </>
      )}
    </div>
  );
}
