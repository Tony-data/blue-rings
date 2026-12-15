"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reloads the list every 5 s while a brief is being written, otherwise every 60 s. */
export function Refresh({ working }: { working: boolean }) {
  const router = useRouter();
  useEffect(() => {
    const id = setInterval(() => !document.hidden && router.refresh(), working ? 5_000 : 60_000);
    return () => clearInterval(id);
  }, [router, working]);
  return null;
}
