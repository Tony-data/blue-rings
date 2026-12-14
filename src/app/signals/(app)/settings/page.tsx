import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { db, getSetting } from "@/lib/signals/db";
import { listKeys } from "@/lib/signals/keys";
import type { Watchers } from "@/app/api/signals/heartbeat/route";
import { pushoverToken, telegramConfigured } from "@/lib/signals/phone";
import { SettingsForms, type Person } from "./forms";

export default function SettingsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-3xl px-5 py-24 text-muted sm:px-8">Loading…</p>}>
      <Settings />
    </Suspense>
  );
}

/** A watcher that checked in within the last minute. Outside render, where reading the clock is fine. */
function isLive(at: number) {
  return Date.now() / 1000 - at < 60;
}

async function Settings() {
  const user = await requireUser();
  const keys = await listKeys(user.id);
  const all = user.isAdmin ? await getSetting("watchers") : null;
  const watcher = user.isAdmin
    ? { beats: Object.values(all ? (JSON.parse(all) as Watchers) : {}).sort((a, b) => b.at - a.at)
        .map((b) => ({ ...b, live: isLive(b.at) })),
        requested: Number(await getSetting("restart_request")) || null }
    : null;
  const sql = await db();
  const people = user.isAdmin
    ? ((await sql`select id, name, email, is_admin from sig_users order by id`) as Person[])
    : [];
  return (
    <SettingsForms
      people={people}
      user={user}
      bot={await telegramConfigured()}
      pushoverApp={!!(await pushoverToken())}
      watcher={watcher}
      keys={keys.map((k) => ({ ...k, created: String(k.created), last_used: k.last_used ? String(k.last_used) : null }))}
    />
  );
}
