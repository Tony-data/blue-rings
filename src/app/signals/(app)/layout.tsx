import Image from "next/image";
import Link from "next/link";
import type { Metadata } from "next";
import { logoutAction } from "../actions";
import { LiveStatus } from "../live-status";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata: Metadata = { title: "Blue Rings · Signals" };

/** Chrome for signed-in Signals pages. Each page checks the session itself (behind Suspense). */
export default function SignalsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <header className="sticky top-0 z-30 border-b border-line bg-paper/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-6 px-5 py-4 sm:px-8">
          <Link href="/signals" className="flex items-center gap-3">
            <Image src="/brand/mark.png" alt="" width={28} height={28} />
            <span className="display text-xl leading-none">Blue Rings</span>
            <span className="eyebrow text-blue">Signals</span>
          </Link>
          <LiveStatus />
          <nav aria-label="Signals" className="ml-auto flex items-center gap-5 text-sm">
            <Link href="/signals#pings" className="hidden sm:inline hover:text-blue">Pings</Link>
            <Link href="/signals#queue" className="hidden sm:inline hover:text-blue">Queue</Link>
            <Link href="/signals/results" className="hover:text-blue">Results</Link>
            <Link href="/signals/research" className="hover:text-blue">Research</Link>
            <Link href="/signals/rulings" className="hover:text-blue">Rulings</Link>
            <Link href="/signals/wallets" className="hover:text-blue">Wallets</Link>
            <Link href="/signals/criteria" className="hover:text-blue">Criteria</Link>
            <Link href="/signals/settings" className="hover:text-blue">Settings</Link>
            <ThemeToggle />
            <form action={logoutAction}>
              <button className="text-muted hover:text-ink">Sign out</button>
            </form>
          </nav>
        </div>
      </header>
      <main className="flex-1">{children}</main>
    </>
  );
}
