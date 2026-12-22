"use client";

import { useEffect, useState } from "react";
import type { Heartbeat } from "../api/signals/heartbeat/route";
import { someone } from "./someone";

const POLL_MS = 10_000; // the bell, from a cache; the database is only asked when it rang, or every half hour
const STALE_S = 35 * 60; // the watchers call every half hour at least (lib/signals/health.ts DOWN_S)

function ago(s: number) {
  if (s < 60) return `${Math.max(0, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** "Live · heard 4m ago": how long since a watcher last called, counting up every second. */
export function LiveStatus() {
  const [beat, setBeat] = useState<{ checkedAt: number; error: string | null } | null | undefined>(undefined);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let stop = false, rang: number | null = null, due = 0, round = 0;
    async function load() {
      try {
        const b = (await fetch("/api/signals/bell", { cache: "no-store" }).then((r) => r.json()).catch(() => null)) as { rang: number } | null;
        if (b && b.rang === rang && Date.now() < due) return; // nothing new: let the database sleep
        const r = await fetch("/api/signals/heartbeat", { cache: "no-store" });
        if (!r.ok) return;
        rang = b?.rang ?? null;
        due = (Math.floor(Date.now() / 1800_000) + 1) * 1800_000 + 45_000; // just after the watchers called, while the database is awake
        const j = (await r.json()) as { now: number; beat: Heartbeat | null; latest?: number | null };
        window.dispatchEvent(new CustomEvent("signals:latest", { detail: j.latest ?? null })); // the board refreshes on a new ping
        if (stop) return;
        setNow(Date.now() / 1000);
        // in this browser's clock: when the Mac last checked = now − (time since the beat arrived + its own lag)
        setBeat(j.beat ? { checkedAt: Date.now() / 1000 - (j.now - j.beat.at) - (j.beat.ago ?? 0), error: j.beat.error } : null);
      } catch {
        /* offline: keep showing the last known state */
      }
    }
    load();
    // paused while the tab is hidden; once a minute when nobody is there (each question counts against Vercel's 1,000,000 a month)
    const poll = setInterval(() => !document.hidden && (someone() || ++round % 6 === 0) && load(), POLL_MS);
    const tick = setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => {
      stop = true;
      clearInterval(poll);
      clearInterval(tick);
    };
  }, []);

  if (beat === undefined) return null;
  const age = beat ? now - beat.checkedAt : Infinity;
  const [dot, text] = !beat
    ? ["bg-[#C98A00]", "Mac not connected yet"]
    : beat.error
      ? ["bg-red", `Watcher error · ${ago(age)}`]
      : age > STALE_S
        ? ["bg-[#C98A00]", `Mac last heard ${ago(age)}: asleep or off?`]
        : ["bg-[#1E8E3E] animate-pulse", `Live · heard ${ago(age)}`];
  return (
    <span className="flex items-center gap-2 text-xs text-muted tabular whitespace-nowrap" role="status"
      title={beat?.error ?? "Your Mac checks the wallets and markets every few seconds and reports here every half hour, and with every ping."}>
      <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
      {text}
    </span>
  );
}
