import { Suspense } from "react";
import { requireUser } from "@/lib/signals/auth";
import { listKeys } from "@/lib/signals/keys";
import { pushoverToken, telegramConfigured } from "@/lib/signals/phone";
import { SettingsForms } from "./forms";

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
  return (
    <SettingsForms
      user={user}
      bot={await telegramConfigured()}
      pushoverApp={!!(await pushoverToken())}
      keys={keys.map((k) => ({ ...k, created: String(k.created), last_used: k.last_used ? String(k.last_used) : null }))}
    />
  );
}
