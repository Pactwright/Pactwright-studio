/**
 * ADR-022: the local stack is shell and YAML, which no other test reads. What is pinned here are the
 * properties that would be dangerous or confusing to lose quietly: nothing listens beyond this machine,
 * generated keys never reach git, contracts are hash-checked before deploy, and every documented command
 * exists.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "../../../..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");

describe("dev/stack", () => {
  const compose = read("dev/stack/docker-compose.yml");
  const up = read("dev/stack/up.sh");
  const lib = read("dev/stack/lib.sh");

  it("publishes every port on 127.0.0.1 only", () => {
    const ports = compose.split("\n").filter((line) => /^\s*-\s*"[^"]*:\d+"\s*$/.test(line));
    expect(ports.length).toBeGreaterThanOrEqual(3);
    for (const line of ports) expect(line, line).toContain('"127.0.0.1:');
  });

  it("keeps its state out of git and its env file private", () => {
    expect(read(".gitignore")).toContain("dev/stack/.state/");
    expect(up).toContain('chmod 600 "$STATE/studio.env"');
  });

  it("keeps the stellar CLI's keys inside the repo, never in the user's keystore", () => {
    expect(lib).toContain('stellar --config-dir "$STATE/stellar"');
    for (const script of ["up.sh", "demo.sh"]) {
      const body = read(`dev/stack/${script}`).replace(/^#.*$/gm, "");
      expect(body, `${script} calls the stellar CLI directly`).not.toMatch(/(^|[\s(;|&])stellar\s+(keys|contract|network|tx)\b/m);
    }
  });

  it("deploys only contracts whose hash it has pinned", () => {
    expect(lib).toMatch(/PACT_WASM_SHA256="[0-9a-f]{64}"/);
    expect(lib).toMatch(/ANCHOR_WASM_SHA256="[0-9a-f]{64}"/);
    expect(up).toContain('fetch_verified "$STATE/wasm/pact.wasm" "$PACT_WASM_URL" "$PACT_WASM_SHA256"');
    expect(up).toContain('fetch_verified "$STATE/wasm/receipt_anchor.wasm" "$ANCHOR_WASM_URL" "$ANCHOR_WASM_SHA256"');
    expect(lib).toContain("Refusing to deploy it.");
  });

  it("writes a configuration chainConfig accepts as local", () => {
    expect(up).toContain("STELLAR_NETWORK=local");
    expect(up).toContain('STELLAR_NETWORK_PASSPHRASE="$LOCAL_PASSPHRASE"');
    expect(lib).toContain('LOCAL_PASSPHRASE="Standalone Network ; February 2017"');
  });

  it("has a script behind every stack command, and they are executable", () => {
    const scripts = JSON.parse(read("package.json")).scripts as Record<string, string>;
    const stack = Object.entries(scripts).filter(([name]) => name.startsWith("stack:"));
    expect(stack.map(([name]) => name).sort()).toEqual(["stack:demo", "stack:dev", "stack:down", "stack:sync", "stack:up"]);
    for (const [, command] of stack) {
      const file = join(ROOT, command.replace(/^bash /, ""));
      expect(existsSync(file), file).toBe(true);
      expect(statSync(file).mode & 0o111, `${file} is not executable`).not.toBe(0);
    }
  });

  it("documents every command and every variable the scripts read", () => {
    const readme = read("dev/stack/README.md");
    for (const name of ["stack:up", "stack:dev", "stack:demo", "stack:sync", "stack:down"]) expect(readme).toContain(name);
    const variables = new Set([...(up + lib + compose + read("dev/stack/demo.sh")).matchAll(/STACK_[A-Z_]+/g)].map((m) => m[0]));
    // Set by up.sh for the compose file, not by a person.
    for (const internal of ["STACK_VERIFIER_SECRET", "STACK_PACT_CONTRACT_ID"]) variables.delete(internal);
    for (const variable of variables) expect(readme, `${variable} is undocumented`).toContain(variable);
  });
});
