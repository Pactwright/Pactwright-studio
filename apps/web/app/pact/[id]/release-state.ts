/**
 * What the release button renders after a press. Lives outside the `"use server"` module because that file
 * may only export async functions (see `merchant/register/state.ts`).
 */
export interface ReleaseFormState {
  outcome:
    | null
    | { kind: "submitted"; message: string; txHash: string }
    | { kind: "settled-elsewhere"; message: string }
    | { kind: "failed"; message: string; command: string | null; retryable: boolean };
}

export const initialReleaseState: ReleaseFormState = { outcome: null };
