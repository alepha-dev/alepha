import { describe, expect, it } from "vitest";

import { sigilFingerprintSource } from "../sigilFingerprint.ts";

describe("sigilFingerprintSource", () => {
  it("keeps one identity across a rebuild", () => {
    // The reason this function exists. Same bug, two deploys: the bundle hash
    // and the line numbers move, the group must not.
    const before = sigilFingerprintSource(
      "TypeError",
      "TypeError: x\n    at render (https://app/entry.iHryQ0pA.js:12:44)",
    );
    const after = sigilFingerprintSource(
      "TypeError",
      "TypeError: x\n    at render (https://app/entry.Zk8_pQ12.js:98:7)",
    );

    expect(after).toBe(before);
  });

  it("keeps one identity across a rebuild of the server bundle, whose chunks are named by hash alone (#Q5331)", () => {
    // The throw sites of two groups split by consecutive deploys of the Bun
    // build: same error, same line and column, two chunk names.
    const name = "SERVER_NOT_READY";
    const at = (chunk: string) =>
      `${name}: Server is not ready yet.\n    at handler (/app/server/bun/${chunk}:13:6581)`;

    expect(sigilFingerprintSource(name, at("B2BjxfJ8.js"))).toBe(
      sigilFingerprintSource(name, at("DpHV9kO-.js")),
    );

    const run = (frame: string) =>
      sigilFingerprintSource("Error", `Error\n    at run (${frame})`);
    expect(run("file:///app/dist/server/node/Qq0-Zz11.js:9:9")).toBe(
      run("file:///app/dist/server/node/Ab3_xY9z.js:1:2"),
    );
    expect(run("server/workerd/a1B2c3D4.js:7:1")).toBe(
      run("server/workerd/GnSZjZA9.js:4:10"),
    );
    expect(
      sigilFingerprintSource(
        "Error",
        "Error\n    at run (server/workerd/GnSZjZA9.js:4:10)",
      ),
    ).toBe("Error:at run (server/workerd/[hash].js)");
  });

  it("keeps a named source file's name, outside the server build or not a hash-length name (#Q5331)", () => {
    const fp = (frame: string) =>
      sigilFingerprintSource("Error", `Error\n    at f (${frame})`);

    expect(fp("/src/users/UserService.ts:3:1")).toBe(
      "Error:at f (/src/users/UserService.ts)",
    );
    expect(fp("/app/index.js:3:1")).toBe("Error:at f (/app/index.js)");
    expect(fp("/app/lib/helpers.js:3:1")).toBe(
      "Error:at f (/app/lib/helpers.js)",
    );
    expect(fp("/app/server/bun/index.js:3:1")).toBe(
      "Error:at f (/app/server/bun/index.js)",
    );
    expect(fp("/app/lib/helpers.js:3:1")).not.toBe(
      fp("/app/lib/handlers.js:3:1"),
    );
  });

  it("separates different throw sites", () => {
    const a = sigilFingerprintSource(
      "TypeError",
      "TypeError: x\n    at render (app.js:1:1)",
    );
    const b = sigilFingerprintSource(
      "TypeError",
      "TypeError: x\n    at save (app.js:1:1)",
    );

    expect(a).not.toBe(b);
  });

  it("separates different error names at the same site", () => {
    const stack = "boom\n    at render (app.js:1:1)";

    expect(sigilFingerprintSource("TypeError", stack)).not.toBe(
      sigilFingerprintSource("RangeError", stack),
    );
  });

  it("uses the first frame, not the message line", () => {
    // The message is attacker-controlled and often carries an id or a value;
    // fingerprinting on it would make every occurrence a new group.
    const withId = sigilFingerprintSource(
      "Error",
      "Error: user 4711 not found\n    at load (app.js:3:9)",
    );
    const withOther = sigilFingerprintSource(
      "Error",
      "Error: user 9999 not found\n    at load (app.js:3:9)",
    );

    expect(withOther).toBe(withId);
  });

  it("still fingerprints a stack with no frames", () => {
    // Some browsers hand over a bare message. Collapsing all of those into one
    // group would be worse than grouping them by their text.
    const a = sigilFingerprintSource("Error", "Script error.");
    const b = sigilFingerprintSource("Error", "Out of memory");

    expect(a).not.toBe(b);
    expect(a).not.toBe("");
  });

  it("fingerprints a failed action on its name, not its stack (#Q4404)", () => {
    const prompts = sigilFingerprintSource(
      "INTERNAL_SERVER_ERROR",
      "",
      "listPrompts",
    );
    const epics = sigilFingerprintSource(
      "INTERNAL_SERVER_ERROR",
      "",
      "getEpics",
    );
    const anywhere = sigilFingerprintSource(
      "INTERNAL_SERVER_ERROR",
      "Error\n    at BatchCollector.flush (entry.js:1:1)",
      "listPrompts",
    );

    expect(prompts).not.toBe(epics);
    expect(anywhere).toBe(prompts);
  });

  it("carries no app identifier, so a fingerprint survives moving sinks", () => {
    const fp = sigilFingerprintSource(
      "Error",
      "Error: x\n    at f (app.js:1:1)",
    );

    expect(fp).toBe("Error:at f (app.js)");
  });
});
