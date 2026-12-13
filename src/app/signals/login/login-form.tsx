"use client";

import { useActionState } from "react";
import { loginAction, type FormState } from "../actions";

const initial: FormState = { error: null, tries: 0 };

export function SignalsLoginForm() {
  const [state, action, pending] = useActionState(loginAction, initial);
  return (
    <form action={action} className="mt-8 space-y-4">
      <label className="block">
        <span className="eyebrow text-muted">Email</span>
        <input name="email" type="email" required autoComplete="username" autoFocus
          className="mt-2 block h-12 w-full border border-line bg-surface px-4 text-ink outline-none focus:border-blue" />
      </label>
      <label className="block">
        <span className="eyebrow text-muted">Password</span>
        <input key={state.tries} name="password" type="password" required autoComplete="current-password"
          aria-invalid={state.error ? true : undefined} aria-describedby="signals-login-error"
          className="mt-2 block h-12 w-full border border-line bg-surface px-4 text-ink outline-none focus:border-blue" />
      </label>
      <p id="signals-login-error" role="alert" className="min-h-5 text-sm text-[#B3261E]">{state.error ?? ""}</p>
      <button type="submit" disabled={pending}
        className="h-12 w-full rounded-full bg-blue font-medium text-white transition-colors hover:bg-blue-deep disabled:opacity-60">
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
