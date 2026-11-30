import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, it } from "vitest";

import { assistantToolGates } from "@/assistant/assistantToolGates.ts";

import { bootAssistant } from "./fixtures/bootAssistant.ts";
import { deriveToolGates } from "./fixtures/deriveToolGates.ts";

/**
 * The gates chat reads to offer a tool (#Q4631) are the gates the tool
 * runs: `assistantToolGates.ts` is generated from the code, and this spec
 * fails when a tool or a gate changed and the file did not.
 *
 * Regenerate it with
 * `UPDATE_TOOL_GATES=1 yarn vitest run test/assistant-tool-gates.spec.ts`
 * (in `lore/apps/lore`), then `yarn oxfmt` the file.
 */
describe("the assistant's tool gates", () => {
  it("are the gates each MCP tool runs, as generated", async ({ expect }) => {
    const ctx = await bootAssistant({ enabled: "1" });
    const derived = deriveToolGates(ctx.alepha);
    await ctx.alepha.stop();
    if (process.env.UPDATE_TOOL_GATES) {
      const file = fileURLToPath(
        new URL("../src/assistant/assistantToolGates.ts", import.meta.url),
      );
      writeFileSync(file, render(derived));
    }
    expect(assistantToolGates).toEqual(derived);
  });
});

const render = (gates: Record<string, string[][]>): string =>
  [
    "/**",
    " * The gates each MCP tool runs, by tool name (#Q4631): every `$action`",
    " * its handler calls, as the permissions that action requires. GENERATED",
    " * from the code by `test/assistant-tool-gates.spec.ts`, which fails",
    " * when it is stale: regenerate it there, never edit it by hand.",
    " *",
    " * A read tool lists every gate it runs; a write tool its writing gates.",
    " * An empty list is a tool gated on sign-in alone. Read by",
    " * `LoreAiToolAccess` to offer a member what their rank lets them run.",
    " */",
    "export const assistantToolGates: Record<string, string[][]> = {",
    ...Object.entries(gates).map(
      ([name, list]) =>
        `  ${name}: [${list.map((gate) => `[${gate.map((it) => JSON.stringify(it)).join(", ")}]`).join(", ")}],`,
    ),
    "};",
    "",
  ].join("\n");
