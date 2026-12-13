import type { Metadata } from "next";
import { RingField } from "@/components/ring-field";
import { SignalsLoginForm } from "./login-form";

export const metadata: Metadata = { title: "Blue Rings · Signals" };

/** Signals has its own sign-in (email + password per person), separate from the site's shared password. */
export default function SignalsLoginPage() {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-paper px-5">
      <RingField className="absolute inset-0 h-full w-full" />
      <div className="relative w-full max-w-sm bg-paper/95 p-8 shadow-[0_24px_60px_-34px_rgba(14,23,30,0.4)]">
        <p className="eyebrow text-blue">Blue Rings / Signals</p>
        <h1 className="display mt-3 text-4xl leading-none text-ink">Sign in</h1>
        <SignalsLoginForm />
      </div>
    </main>
  );
}
