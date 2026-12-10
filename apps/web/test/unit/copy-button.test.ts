/**
 * #80: a copy button next to pact IDs, addresses and transaction hashes.
 *
 * This suite has no DOM (the issue allows no new dependency), so React's `useState` is replaced by a
 * one-slot harness: the test sets the slot, calls the component again, and reads the element tree React
 * returns. The component's own code, click handler and state transitions are the real ones; only the
 * renderer is replaced. `TxLink` and the pact page have no hooks, so their trees are read directly.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactElement, ReactNode } from "react";

const HERE = dirname(fileURLToPath(import.meta.url));
const CSS = readFileSync(join(HERE, "../../app/globals.css"), "utf8");

const harness = vi.hoisted(() => ({
  value: undefined as unknown,
  initialised: false,
}));

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return {
    ...react,
    useState: <T,>(initial: T) => {
      if (!harness.initialised) {
        harness.value = initial;
        harness.initialised = true;
      }
      return [
        harness.value as T,
        (next: T | ((previous: T) => T)) => {
          harness.value = typeof next === "function" ? (next as (previous: T) => T)(harness.value as T) : next;
        },
      ];
    },
  } as typeof react;
});

import { CopyButton } from "@/components/CopyButton";
import { AccountLink, ContractLink, TxLink } from "@/components/TxLink";
import PactPage from "@/app/pact/[id]/page";
import { getPactById } from "@/lib/pacts";
import { readReleaseView } from "@/lib/release-view";
import { readVerdictView } from "@/lib/verdict-view";

vi.mock("@/lib/pacts", () => ({ getPactById: vi.fn() }));
vi.mock("@/lib/release-view", () => ({ readReleaseView: vi.fn() }));
vi.mock("@/lib/verdict-view", () => ({ readVerdictView: vi.fn() }));

type El = ReactElement<Record<string, unknown>>;

function isElement(node: ReactNode): node is El {
  return typeof node === "object" && node !== null && "type" in node && "props" in node;
}

/** Every host or component element in the tree, in document order. */
function elements(node: ReactNode): El[] {
  const out: El[] = [];
  const visit = (n: ReactNode) => {
    if (Array.isArray(n)) return n.forEach(visit);
    if (!isElement(n)) return;
    out.push(n);
    visit(n.props.children as ReactNode);
  };
  visit(node);
  return out;
}

function textOf(node: ReactNode): string {
  const parts: string[] = [];
  const visit = (n: ReactNode) => {
    if (typeof n === "string" || typeof n === "number") parts.push(String(n));
    else if (Array.isArray(n)) n.forEach(visit);
    else if (isElement(n)) visit(n.props.children as ReactNode);
  };
  visit(node);
  return parts.join("");
}

const VALUE = "ab".repeat(32);

/** Render the component with an empty state slot, as a fresh mount would. */
function mount(props: { value: string; label: string }) {
  harness.value = undefined;
  harness.initialised = false;
  return CopyButton(props);
}

function buttonOf(tree: ReactNode): El {
  const button = elements(tree).find((el) => el.type === "button");
  expect(button, "no <button> in the tree").toBeDefined();
  return button as El;
}

function liveOf(tree: ReactNode): El {
  const live = elements(tree).find((el) => el.props["aria-live"] === "polite");
  expect(live, "no aria-live region in the tree").toBeDefined();
  return live as El;
}

const writeText = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  writeText.mockReset();
  vi.stubGlobal("navigator", { clipboard: { writeText } });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("#80 the copy button", () => {
  it("is a native button with an accessible name and no keyboard trap of its own", () => {
    const tree = mount({ value: VALUE, label: "Copy pact ID" });
    const button = buttonOf(tree);

    expect(button.props.type).toBe("button"); // not "submit": there is no form
    expect(button.props["aria-label"]).toBe("Copy pact ID");
    expect(button.props.disabled).toBeUndefined();
    expect(button.props.tabIndex).toBeUndefined(); // Tab reaches it
    expect(button.props.onKeyDown).toBeUndefined(); // Enter and Space are the button's own activation
    expect(typeof button.props.onClick).toBe("function");
    expect(textOf(button)).toBe("Copy");
  });

  it("is covered by the visible focus rule, and its class does not switch the outline off", () => {
    const button = buttonOf(mount({ value: VALUE, label: "Copy pact ID" }));
    expect(button.props.className).toBe("sim-tab");

    const focusRule = CSS.match(/:focus-visible\s*\{[^}]*\}/);
    expect(focusRule, "globals.css has no :focus-visible rule").not.toBeNull();
    expect(focusRule?.[0]).toMatch(/outline:\s*\d+px solid/);

    const classRule = CSS.match(/\.sim-tab\s*\{[^}]*\}/);
    expect(classRule, "globals.css has no .sim-tab rule").not.toBeNull();
    expect(classRule?.[0]).not.toMatch(/outline:\s*(none|0)\b/);
  });

  it("starts with an empty polite live region, so the first confirmation is announced", () => {
    const live = liveOf(mount({ value: VALUE, label: "Copy pact ID" }));
    expect(live.props.role).toBe("status");
    expect(live.props["aria-live"]).toBe("polite");
    expect(textOf(live)).toBe("");
  });

  it("copies the exact value and confirms it as visible text in the live region", async () => {
    writeText.mockResolvedValue(undefined);
    const before = mount({ value: VALUE, label: "Copy pact ID" });

    await (buttonOf(before).props.onClick as () => Promise<void>)();

    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith(VALUE);

    const after = CopyButton({ value: VALUE, label: "Copy pact ID" });
    expect(textOf(liveOf(after))).toBe("Copied");
    expect(textOf(liveOf(after))).not.toBe("");
  });

  it("keeps the focused button in place when the copy succeeds", async () => {
    writeText.mockResolvedValue(undefined);
    const before = mount({ value: VALUE, label: "Copy pact ID" });
    await (buttonOf(before).props.onClick as () => Promise<void>)();

    const after = CopyButton({ value: VALUE, label: "Copy pact ID" });
    const buttons = elements(after).filter((el) => el.type === "button");
    // One button, unchanged name and type: the confirmation is a sibling, so focus is not moved or lost.
    expect(buttons).toHaveLength(1);
    expect(buttons[0].props["aria-label"]).toBe("Copy pact ID");
    expect(buttons[0].props.type).toBe("button");
    expect(buttons[0].props.disabled).toBeUndefined();
  });

  it("says the copy failed instead of claiming success", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const before = mount({ value: VALUE, label: "Copy pact ID" });

    await expect((buttonOf(before).props.onClick as () => Promise<void>)()).resolves.toBeUndefined();

    const after = CopyButton({ value: VALUE, label: "Copy pact ID" });
    expect(textOf(liveOf(after))).toBe("Copy failed");
  });

  it("reports a failure when the browser has no clipboard at all", async () => {
    vi.stubGlobal("navigator", {});
    const before = mount({ value: VALUE, label: "Copy pact ID" });

    await expect((buttonOf(before).props.onClick as () => Promise<void>)()).resolves.toBeUndefined();

    const after = CopyButton({ value: VALUE, label: "Copy pact ID" });
    expect(writeText).not.toHaveBeenCalled();
    expect(textOf(liveOf(after))).toBe("Copy failed");
  });
});

describe("#80 the link components", () => {
  const HASH = "cd".repeat(32);
  const ADDRESS = `G${"A".repeat(55)}`;
  const CONTRACT = `C${"A".repeat(55)}`;

  const copy = (tree: ReactNode) => elements(tree).find((el) => el.type === CopyButton) as El;

  it("puts a copy button next to a transaction hash and copies it in full, not as shortened text", () => {
    const tree = TxLink({ hash: HASH });
    expect(copy(tree).props.value).toBe(HASH);
    expect(copy(tree).props.label).toBe("Copy transaction hash");

    const displayed = elements(tree).find((el) => el.type === "code") as El;
    expect(textOf(displayed)).toBe(`${HASH.slice(0, 8)}…${HASH.slice(-8)}`);
    expect(copy(tree).props.value).not.toBe(textOf(displayed));
  });

  it("puts one next to an address, named by whichever caller knows whose address it is", () => {
    const generic = AccountLink({ address: ADDRESS });
    expect(copy(generic).props.value).toBe(ADDRESS);
    expect(copy(generic).props.label).toBe("Copy address");

    const buyer = AccountLink({ address: ADDRESS, copyLabel: "Copy buyer address" });
    expect(copy(buyer).props.label).toBe("Copy buyer address");
  });

  it("names a contract copy as the contract address it is", () => {
    const tree = ContractLink({ contractId: CONTRACT });
    expect(copy(tree).props.value).toBe(CONTRACT);
    expect(copy(tree).props.label).toBe("Copy contract address");
  });
});

describe("#80 the pact page", () => {
  const ID = "ef".repeat(32);
  const BUYER = `G${"B".repeat(55)}`;
  const SELLER = `G${"S".repeat(55)}`;

  const pactRow = {
    pact_id: ID,
    state: "funded",
    mode: "escrow",
    cap: "10.5",
    to_seller: "0",
    to_buyer: "0",
    buyer: BUYER,
    seller: SELLER,
    silence: "refund",
    resource_url: null,
    condition_hash: "ab".repeat(32),
    metered: false,
    verdict_deadline: 1,
    settle_deadline: 2,
    condition: null,
  };

  it("offers the pact ID and both addresses by name", async () => {
    vi.mocked(getPactById).mockResolvedValue({ pact: pactRow as never, events: [] });
    vi.mocked(readReleaseView).mockResolvedValue(null as never);
    vi.mocked(readVerdictView).mockResolvedValue(null as never);

    const tree = await PactPage({ params: Promise.resolve({ id: ID }) });

    const copies = elements(tree).filter((el) => el.type === CopyButton);
    expect(copies.map((el) => el.props.label)).toEqual(["Copy pact ID"]);
    expect(copies[0].props.value).toBe(ID);

    const accounts = elements(tree).filter((el) => el.type === AccountLink);
    expect(accounts.map((el) => el.props.copyLabel)).toEqual(["Copy buyer address", "Copy seller address"]);
    expect(accounts.map((el) => el.props.address)).toEqual([BUYER, SELLER]);
  });
});


