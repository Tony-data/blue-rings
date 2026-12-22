/** The bell (lib/signals/bell.ts): served from Vercel's cache, rebuilt only when it rings. */
import { bell } from "@/lib/signals/bell";

export async function GET() {
  return Response.json({ rang: await bell() });
}
