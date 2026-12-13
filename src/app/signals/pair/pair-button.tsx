"use client";

import { useActionState } from "react";
import { approvePairAction, type FormState } from "../actions";

export function PairButton({ id }: { id: string }) {
  const [state, run, pending] = useActionState(approvePairAction.bind(null, id), { error: null, tries: 0 } as FormState);
  return (
    <form action={run} className="mt-8">
      <button disabled={pending || !!state.message} className="h-12 rounded-full bg-blue px-8 font-medium text-white hover:bg-blue-deep disabled:opacity-60">
        {state.message ? "Approved" : pending ? "Approving…" : "Approve this computer"}
      </button>
      <p role="status" className={`mt-3 text-sm ${state.error ? "text-[#B3261E]" : "text-blue"}`}>{state.error ?? state.message ?? ""}</p>
    </form>
  );
}
