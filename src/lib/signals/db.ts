/**
 * Signals storage: Neon Postgres (connected in Vercel → Storage, which sets DATABASE_URL).
 * Tables are created on first use, so a fresh database needs no manual step.
 * Every query goes through the tagged template, which sends values as parameters, never as SQL text.
 */
import { neon } from "@neondatabase/serverless";

function client() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  return neon(url);
}

let ready: Promise<void> | null = null;

/** The database client, after the tables exist. */
export async function db() {
  const sql = client();
  ready ??= createTables(sql).catch((err) => {
    ready = null;
    throw err;
  });
  await ready;
  return sql;
}

async function createTables(sql: ReturnType<typeof client>) {
  await sql.transaction([
    sql`create table if not exists sig_users (
      id serial primary key,
      email text not null unique,
      name text not null,
      pw_hash text not null,
      is_admin boolean not null default false,
      telegram_chat_id bigint unique,
      pushover_user text,
      created timestamptz not null default now())`,
    sql`create table if not exists sig_sessions (
      token_hash text primary key,
      user_id int not null references sig_users(id) on delete cascade,
      created timestamptz not null default now(),
      expires timestamptz not null)`,
    sql`create table if not exists sig_login_failures (
      bucket text not null,
      at timestamptz not null default now())`,
    sql`create index if not exists sig_login_failures_bucket on sig_login_failures (bucket, at)`,
    sql`create table if not exists sig_keys (
      key_hash text primary key,
      user_id int not null references sig_users(id) on delete cascade,
      kind text not null check (kind in ('watcher', 'helper')),
      label text not null,
      created timestamptz not null default now(),
      last_used timestamptz)`,
    sql`create table if not exists sig_pings (
      id serial primary key,
      source_id bigint not null unique,
      received timestamptz not null default now(),
      trade_ts bigint not null,
      kind text not null,
      headline text not null,
      body text not null,
      url text not null,
      wallets text,
      side text,
      outcome text,
      title text,
      price double precision,
      usd double precision,
      token_id text,
      condition_id text,
      grade text,
      score int,
      reasons jsonb not null default '[]',
      price_now double precision,
      move_from double precision,
      move_secs int,
      n_trades int,
      n_wallets int,
      fill_ok boolean,
      fill_text text,
      notified boolean not null default false)`,
    sql`create index if not exists sig_pings_trade_ts on sig_pings (trade_ts desc)`,
    sql`create index if not exists sig_pings_token_wallet on sig_pings (token_id, wallets, trade_ts)`,
    // why a ping can't be approved (a repeat add, a longshot, an agreement note); null = approvable
    sql`alter table sig_pings add column if not exists hold text`,
    // what auto-buy decided when the ping arrived (the Telegram note): the only record of why one wasn't bought
    sql`alter table sig_pings add column if not exists auto_note text`,
    // the price 1, 5 and 15 minutes after the ping, saved once read: Polymarket drops 1-minute prices after ~7 days
    sql`alter table sig_pings add column if not exists delayed jsonb`,
    // two watchers (Mac + backup PC) send the same pings: source ids are a 48-bit hash of the trade, and `dedupe`
    // (kind|token|side|trade time|wallets) is unique, so the second copy of a ping is dropped, not stored or sent
    // one-off migrations, guarded so a cold start doesn't lock sig_pings or scan it once they've run
    sql`do $$ begin
      if (select data_type from information_schema.columns where table_name = 'sig_pings' and column_name = 'source_id') <> 'bigint'
      then alter table sig_pings alter column source_id type bigint; end if; end $$`,
    sql`alter table sig_pings add column if not exists dedupe text`,
    sql`do $$ begin
      if exists (select 1 from sig_pings where dedupe is null) then
        update sig_pings set dedupe = concat_ws('|', kind, coalesce(token_id, ''), coalesce(side, ''), trade_ts, coalesce(wallets, ''))
        where dedupe is null and id in (select min(id) from sig_pings group by kind, token_id, side, trade_ts, wallets);
      end if; end $$`,
    sql`create unique index if not exists sig_pings_dedupe on sig_pings (dedupe)`,
    // auto-buy: one buy per approved ping (stake from prices.ts stakeFor) (queued -> sending -> filled / failed), see api/signals/orders
    sql`create table if not exists sig_orders (
      ping_id int primary key references sig_pings(id) on delete cascade,
      status text not null check (status in ('queued', 'sending', 'filled', 'failed')),
      usd double precision,
      shares double precision,
      order_id text,
      error text,
      created timestamptz not null default now(),
      updated timestamptz not null default now())`,
    sql`alter table sig_orders add column if not exists via text`, // 'auto' = bought with no tap (lib/signals/autobuy.ts)
    sql`alter table sig_orders add column if not exists sent timestamptz`, // when the buyer claimed it: Settings → speed
    // best ask when the buyer placed it: a shadow test of "skip if the ask fell 0.5¢ under the ping" (FINDINGS #80)
    sql`alter table sig_orders add column if not exists ask_at_buy double precision`,
    sql`alter table sig_orders add column if not exists stake double precision`, // dollars to spend: prices.stakeFor()
    sql`alter table sig_orders add column if not exists claim text`, // the buyer's code for its claim: autobuy.ts claimOrder
    sql`alter table sig_orders add column if not exists stages jsonb`, // the buyer's clock at each step of the buy
    // the auto-buy check: when it started and when it finished, so a second watcher's copy can wait for it or redo it
    sql`alter table sig_pings add column if not exists eval_at timestamptz`,
    sql`alter table sig_pings add column if not exists eval_done boolean not null default false`,
    sql`alter table sig_pings add column if not exists last_fill double precision`, // the wallet's newest fill price
    // true: that fill was its waiting bid being sold into; false: it took the offer; null: not known. The buyer pays less then
    sql`alter table sig_pings add column if not exists waited boolean`,
    sql`create table if not exists sig_decisions (
      ping_id int not null references sig_pings(id) on delete cascade,
      user_id int not null references sig_users(id) on delete cascade,
      status text not null check (status in ('approved', 'skipped')),
      via text not null,
      decided timestamptz not null default now(),
      done timestamptz,
      primary key (ping_id, user_id))`,
    sql`create table if not exists sig_tg_codes (
      code_hash text primary key,
      user_id int not null references sig_users(id) on delete cascade,
      expires timestamptz not null)`,
    sql`create table if not exists sig_tg_messages (
      ping_id int not null references sig_pings(id) on delete cascade,
      user_id int not null references sig_users(id) on delete cascade,
      chat_id bigint not null,
      message_id bigint not null,
      primary key (ping_id, user_id))`,
    sql`alter table sig_tg_messages add column if not exists closed boolean not null default false`, // buttons gone
    // copied wallets that got out of a bet we hold, already told: 1 = half gone, 2 = nearly all (lib/signals/exits.ts)
    sql`create table if not exists sig_exits (
      token_id text not null,
      wallet text not null,
      level int not null,
      at timestamptz not null default now(),
      primary key (token_id, wallet))`,
    // Polymarket's warnings and rulings on markets we pinged, and how many disputes each held market has had (lib/signals/rulings.ts)
    sql`create table if not exists sig_rulings (
      id serial primary key,
      question text not null,
      kind text not null check (kind in ('warning', 'ruling')),
      at timestamptz not null,
      title text not null,
      url text not null,
      tokens text[] not null,
      text text not null,
      unique (question, at, kind))`,
    sql`create table if not exists sig_disputes (
      question text primary key,
      n int not null)`,
    sql`create table if not exists sig_settings (
      key text primary key,
      value text not null)`,
    sql`create table if not exists sig_pairs (
      id text primary key,
      poll_hash text not null,
      code text not null,
      expires timestamptz not null,
      payload text)`,
    sql`create table if not exists sig_wallets (
      id serial primary key,
      query text not null,
      wallet text unique,
      label text,
      state text not null check (state in ('pending', 'active', 'failed')),
      error text,
      profile jsonb,
      added_by text,
      added timestamptz not null default now(),
      updated timestamptz not null default now())`,
    sql`create table if not exists sig_invites (
      token_hash text primary key,
      email text not null,
      name text not null,
      expires timestamptz not null)`,
    sql`create table if not exists sig_research (
      id serial primary key,
      market text not null,
      ping_id int references sig_pings(id) on delete set null,
      title text,
      status text not null,
      take text,
      take_line text,
      brief text,
      sources jsonb,
      model text,
      cost numeric,
      error text,
      created timestamptz not null default now())`,
    sql`create index if not exists sig_research_market on sig_research (market, created desc)`,
    // the trading account's P&L once an hour (lib/signals/account.ts), for the board's curve and "today"
    sql`create table if not exists sig_pnl (t timestamptz primary key default now(), pnl double precision not null)`,
  ]);
}

/** Owner settings kept in the database (bot tokens), so they can be set from the Settings page. */
export async function getSetting(key: string): Promise<string | null> {
  const sql = await db();
  const rows = (await sql`select value from sig_settings where key = ${key}`) as { value: string }[];
  return rows[0]?.value ?? null;
}

export async function setSetting(key: string, value: string | null) {
  const sql = await db();
  if (value === null) await sql`delete from sig_settings where key = ${key}`;
  else await sql`insert into sig_settings values (${key}, ${value}) on conflict (key) do update set value = excluded.value`;
}
