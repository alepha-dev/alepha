import { AGENT_MODELS, modelBelongsTo } from "@lore/core/schemas";
import { describe, it } from "vitest";

import { PromptRunService } from "../src/api/services/PromptRunService.ts";

/**
 * A run's model (#Q4504): a family alias of the one shared list is its
 * latest id, on the server as in the run dialog.
 */
describe("PromptRunService.modelOf", () => {
  it("resolves a family alias to its latest id, for the run's agent or any", ({
    expect,
  }) => {
    const opus = AGENT_MODELS.claude!.find((it) => it.alias === "claude-opus")!;
    expect(PromptRunService.modelOf("claude", "claude-opus")).toBe(opus.model);
    expect(PromptRunService.modelOf(undefined, "claude-opus")).toBe(opus.model);
  });

  it("resolves a Copilot run's Claude family to Copilot's dotted id (#Q4882)", ({
    expect,
  }) => {
    expect(PromptRunService.modelOf("copilot", "claude-opus")).toBe(
      "claude-opus-5.5",
    );
  });

  it("keeps an id, a name it does not know and an absent model as given", ({
    expect,
  }) => {
    expect(PromptRunService.modelOf("claude", "claude-opus-5-5")).toBe(
      "claude-opus-5-5",
    );
    expect(PromptRunService.modelOf("claude", "sonnet")).toBe("sonnet");
    expect(PromptRunService.modelOf("copilot", "flash")).toBe("flash");
    expect(PromptRunService.modelOf("claude", undefined)).toBeUndefined();
  });
});

/**
 * A model belongs to the account's agent (#Q4636): a stored model of
 * another agent fails the job at start.
 */
describe("modelBelongsTo", () => {
  it("takes Claude's ids, family aliases and short aliases, and nothing else", ({
    expect,
  }) => {
    for (const model of [
      "claude-opus-5-5",
      "claude-opus",
      "opus",
      "sonnet[1m]",
      "haiku",
    ])
      expect(modelBelongsTo("claude", model)).toBe(true);
    for (const model of ["gemini-2.5-pro", "gpt-5", "flash"])
      expect(modelBelongsTo("claude", model)).toBe(false);
    expect(Object.keys(AGENT_MODELS)).toEqual([
      "claude",
      "copilot",
      "antigravity",
      "codex",
    ]);
  });

  it("takes Antigravity's Gemini and 3P models plus any live host-reported model (#Q4878)", ({
    expect,
  }) => {
    for (const model of [
      "gemini-4-neon",
      "gemini-4-neon-high",
      "gemini-4-carbon",
      "gemini-pro-orchestrator-neon",
      "claude-opus-5-5-high",
      "claude-sonnet-5-5-high",
    ])
      expect(modelBelongsTo("antigravity", model)).toBe(true);
    expect(modelBelongsTo("antigravity", "auto")).toBe(false);
    expect(
      modelBelongsTo("antigravity", "custom-new-model", [
        { id: "custom-new-model" },
      ]),
    ).toBe(true);
  });

  it("takes Copilot's auto, its own ids for Claude, GPT and Gemini, and no Claude Code alias or id (#Q4648, #Q4882)", ({
    expect,
  }) => {
    for (const model of [
      "auto",
      "mai-code-2-flash",
      "claude-opus",
      "claude-opus-5.5",
      "claude-sonnet-4.8",
      "gpt-5.6-sol",
      "gemini-3-pro",
    ])
      expect(modelBelongsTo("copilot", model)).toBe(true);
    for (const model of ["claude-opus-5-5", "opus", "sonnet", "flash"])
      expect(modelBelongsTo("copilot", model)).toBe(false);
    expect(modelBelongsTo("claude", "auto")).toBe(false);
  });
});
