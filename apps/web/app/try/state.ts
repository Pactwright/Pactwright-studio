/** What the playground's button renders after a press. Outside the `"use server"` file, which may only export async functions. */
export interface TryState {
  outcome:
    | null
    | { kind: "opened"; pactId: string; txHash: string; verdictDeadline: number; indexed: boolean }
    | { kind: "failed"; message: string; retryable: boolean };
}

export const initialTryState: TryState = { outcome: null };
