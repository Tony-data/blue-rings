"use client";

import { useEffect, useState } from "react";
import type { Heartbeat } from "../api/signals/heartbeat/route";

const POLL_MS = 10_000;
const STALE_S = 60;

function ago(s: number) {
  if (s < 60) return `${Math.max(0, Math.round(s))}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

/** "Live · checked 4s ago": how long since the Mac watcher last checked the wallets, counting up every second. */
export function LiveStatus() {
  const [beat, setBeat] = useState<{ checkedAt: number; error: string | null } | null | undefined>(undefined);
  const [now, setNow] = useState(0);

  useEffect(() => {
    let stop = false;
    async function load() {
      try {
        const r = await fetch("/api/signals/heartbeat", { cache: "no-store" });
        if (!r.ok) return;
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
    const poll = setInterval(() => !document.hidden && load(), POLL_MS); // paused while the tab is hidden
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
      ? ["bg-[#B3261E]", `Watcher error · ${ago(age)}`]
      : age > STALE_S
        ? ["bg-[#C98A00]", `Mac last checked ${ago(age)}: asleep or off?`]
        : ["bg-[#1E8E3E] animate-pulse", `Live · checked ${ago(age)}`];
  return (
    <span className="flex items-center gap-2 text-xs text-muted tabular whitespace-nowrap" role="status"
      title={beat?.error ?? "Your Mac checks the wallets and markets every few seconds and reports here every 10 seconds."}>
      <span className={`inline-block h-2 w-2 rounded-full ${dot}`} />
      {text}
    </span>
  );
}
