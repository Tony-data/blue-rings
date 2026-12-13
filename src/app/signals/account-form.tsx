"use client";

import { useActionState } from "react";
import type { FormState } from "./actions";

const initial: FormState = { error: null, tries: 0 };
const input = "mt-2 block h-12 w-full border border-line bg-surface px-4 text-ink outline-none focus:border-blue";

export function AccountForm({
  action,
  withName = false,
  withEmail = false,
  hidden = {},
  button,
}: {
  action: (prev: FormState, form: FormData) => Promise<FormState>;
  withName?: boolean;
  withEmail?: boolean;
  hidden?: Record<string, string>;
  button: string;
}) {
  const [state, run, pending] = useActionState(action, initial);
  return (
    <form action={run} className="mt-6 space-y-4">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      {withName && (
        <label className="block"><span className="eyebrow text-muted">Your name</span>
          <input name="name" required maxLength={60} autoComplete="name" className={input} /></label>
      )}
      {withEmail && (
        <label className="block"><span className="eyebrow text-muted">Email</span>
          <input name="email" type="email" required autoComplete="username" className={input} /></label>
      )}
      <label className="block"><span className="eyebrow text-muted">Password (12+ characters)</span>
        <input name="password" type="password" required minLength={12} autoComplete="new-password" className={input} /></label>
      <label className="block"><span className="eyebrow text-muted">Type it again</span>
        <input name="confirm" type="password" required minLength={12} autoComplete="new-password" className={input} /></label>
      <p role="alert" className="min-h-5 text-sm text-[#B3261E]">{state.error ?? ""}</p>
      <button disabled={pending} className="h-12 w-full rounded-full bg-blue font-medium text-white hover:bg-blue-deep disabled:opacity-60">
        {pending ? "One moment…" : button}
      </button>
    </form>
  );
}
