import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { db, getSetting } from "@/lib/signals/db";
import { listKeys } from "@/lib/signals/keys";
import type { Heartbeat } from "@/app/api/signals/heartbeat/route";
import { pushoverToken, telegramConfigured } from "@/lib/signals/phone";
import { SettingsForms, type Person } from "./forms";

export default function SettingsPage() {
  return (
    <Suspense fallback={<p className="mx-auto max-w-3xl px-5 py-24 text-muted sm:px-8">Loading…</p>}>
      <Settings />
    </Suspense>
  );
}

async function Settings() {
  const user = await requireUser();
  const keys = await listKeys(user.id);
  const beat = user.isAdmin ? await getSetting("heartbeat") : null;
  const watcher = user.isAdmin
    ? { beat: beat ? (JSON.parse(beat) as Heartbeat) : null, requested: Number(await getSetting("restart_request")) || null }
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
