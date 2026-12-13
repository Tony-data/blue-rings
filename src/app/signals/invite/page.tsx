import type { Metadata } from "next";
import { Suspense } from "react";
import { RingField } from "@/components/ring-field";
import { AccountForm } from "../account-form";
import { acceptInviteAction } from "../actions";

export const metadata: Metadata = { title: "Blue Rings · Join Signals" };

/** Someone opening their invite link chooses a password. The link (its token) is checked when they submit. */
export default function InvitePage({ searchParams }: PageProps<"/signals/invite">) {
  return (
    <main className="relative flex min-h-dvh items-center justify-center overflow-hidden bg-paper px-5">
      <RingField className="absolute inset-0 h-full w-full" />
      <div className="relative w-full max-w-sm bg-paper/95 p-8 shadow-[0_24px_60px_-34px_rgba(14,23,30,0.4)]">
        <p className="eyebrow text-blue">Blue Rings / Signals</p>
        <h1 className="display mt-3 text-4xl leading-none text-ink">Choose a password</h1>
        <p className="mt-3 text-sm text-muted">You&apos;ve been invited to Signals. Pick a password to finish.</p>
        <Suspense fallback={null}>
          <InviteToken searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}

async function InviteToken({ searchParams }: { searchParams: PageProps<"/signals/invite">["searchParams"] }) {
  const t = (await searchParams).t;
  return <AccountForm action={acceptInviteAction} hidden={{ t: typeof t === "string" ? t : "" }} button="Join" />;
}
