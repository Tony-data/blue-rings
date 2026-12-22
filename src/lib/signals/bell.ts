/**
 * The bell: a number that changes when something happened that a computer elsewhere must act on now (an approval, an
 * auto-buy, "Update & restart", a wallet added or removed, a new ping). Its address, GET /api/signals/bell, is a cached
 * file to Vercel: asking runs no function and wakes no database, so watchers, helpers and open pages can ask all day while
 * the database sleeps (Neon counts every minute it is awake). Nothing private in it: a stranger learns that something
 * changed, not what.
 */
import { cacheLife, cacheTag, revalidateTag } from "next/cache";

export async function bell(): Promise<number> {
  "use cache";
  cacheTag("bell");
  cacheLife("max");
  return Date.now();
}

/** Call from a server action or a route handler, after the change is stored. */
export const ring = () => revalidateTag("bell", { expire: 0 });
