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

  it("keeps an id, a name it does not know and an absent model as given", ({
    expect,
  }) => {
    expect(PromptRunService.modelOf("claude", "claude-opus-5-5")).toBe(
      "claude-opus-5-5",
    );
    expect(PromptRunService.modelOf("claude", "sonnet")).toBe("sonnet");
    expect(PromptRunService.modelOf("copilot", "claude-opus")).toBe(
      "claude-opus",
    );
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
    expect(Object.keys(AGENT_MODELS)).toEqual(["claude", "copilot"]);
  });

  it("takes Copilot's auto and the ids its run showed, and no Claude alias (#Q4648)", ({
    expect,
  }) => {
    for (const model of ["auto", "mai-code-2-flash"])
      expect(modelBelongsTo("copilot", model)).toBe(true);
    for (const model of ["claude-opus-5-5", "opus", "gpt-5"])
      expect(modelBelongsTo("copilot", model)).toBe(false);
    expect(modelBelongsTo("claude", "auto")).toBe(false);
  });
});
