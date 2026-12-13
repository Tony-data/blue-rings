import { NextResponse, type NextRequest } from "next/server";
import { AUTH_COOKIE, isValidSession } from "@/lib/auth-token";

const SIGNALS_COOKIE = "br_signals";

/**
 * Runs before every page.
 * - Signals (/signals) has its own per-person sign-in: without its session cookie you're sent to /signals/login.
 *   The pages check the session against the database themselves; this only turns strangers away early.
 * - Everything else needs the shared site password: without a valid cookie you're sent to /login.
 *   Fails closed: if SITE_PASSWORD isn't set, nobody gets in.
 */
export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (pathname === "/signals" || pathname.startsWith("/signals/")) {
    const open = ["/signals/login", "/signals/setup", "/signals/invite"]; // check their own rules
    if (open.includes(pathname) || request.cookies.has(SIGNALS_COOKIE)) return NextResponse.next();
    return redirectTo(request, "/signals/login");
  }

  const password = process.env.SITE_PASSWORD;
  const token = request.cookies.get(AUTH_COOKIE)?.value;
  if (password && token && (await isValidSession(token, password))) {
    return NextResponse.next();
  }
  return redirectTo(request, "/login");
}

function redirectTo(request: NextRequest, path: string) {
  const url = request.nextUrl.clone();
  url.pathname = path;
  url.search = "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    // Everything except the login page, Signals' own APIs (they check their own keys), framework assets, brand
    // images and icons.
    "/((?!login|api/signals|api/telegram|_next/static|_next/image|brand/|icon\\.png|apple-icon\\.png|robots\\.txt|favicon\\.ico).*)",
  ],
};
