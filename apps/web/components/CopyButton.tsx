"use client";

import { useState } from "react";

/** What the last copy attempt did; the live region only changes when the answer does. */
type CopyStatus = "idle" | "copied" | "failed";

export interface CopyButtonProps {
  /** The exact text put on the clipboard, never the shortened form shown on screen. */
  value: string;
  /** The accessible name, naming the thing copied: "Copy pact ID", "Copy buyer address", ... */
  label: string;
}

/**
 * Copy a pact ID, an address or a transaction hash. ROADMAP S-33.
 *
 * It is a native `<button>`, so Tab reaches it, Enter and Space activate it, and the global
 * `:focus-visible` rule shows where focus is. The outcome is written next to the button ("Copied" or
 * "Copy failed") inside a polite live region, so it is both visible and announced. The button itself is
 * never replaced or disabled on success, so focus stays where the visitor put it.
 *
 * Styled with the existing compact `.sim-tab` control: this issue's file region excludes `globals.css`,
 * so no new rule is added here.
 */
export function CopyButton({ value, label }: CopyButtonProps) {
  const [status, setStatus] = useState<CopyStatus>("idle");

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      setStatus("copied");
    } catch {
      // No clipboard (an insecure context) or a refused write is not a success, and must not look like one.
      setStatus("failed");
    }
  }

  return (
    <>
      <button type="button" className="sim-tab" aria-label={label} onClick={copy}>
        Copy
      </button>{" "}
      <span role="status" aria-live="polite">
        {status === "copied" ? "Copied" : status === "failed" ? "Copy failed" : ""}
      </span>
    </>
  );
}
