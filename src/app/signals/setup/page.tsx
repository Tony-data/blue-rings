import type { Metadata } from "next";
import { RingField } from "@/components/ring-field";
import { AccountForm } from "../account-form";
import { setupAction } from "../actions";

export const metadata: Metadata = { title: "Blue Rings · Signals setup" };

/** One-time: create the owner's account. Works only before any account exists, for someone signed in with the site password. */
export default function SetupPage() {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-paper px-5">
      <RingField className="absolute inset-0 h-full w-full" />
      <div className="relative w-full max-w-sm bg-paper/95 p-8 shadow-[0_24px_60px_-34px_rgba(14,23,30,0.4)]">
        <p className="eyebrow text-blue">Blue Rings / Signals</p>
        <h1 className="display mt-3 text-4xl leading-none text-ink">Create your account</h1>
        <p className="mt-3 text-sm text-muted">
          This is the owner account. Not working? <a className="text-blue underline" href="/login?next=/signals/setup">Sign in to the site first</a>.
        </p>
        <AccountForm action={setupAction} withName withEmail button="Create account" />
      </div>
    </main>
  );
}
