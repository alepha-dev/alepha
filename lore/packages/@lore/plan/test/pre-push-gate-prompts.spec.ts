import { describe, it } from "vitest";

import { dependencyUpdatePromptTextFor } from "../src/api/prompts/dependencyUpdatePrompt.ts";
import { landingRule } from "../src/api/prompts/landingRule.ts";
import { vendorSyncPromptTextFor } from "../src/api/prompts/vendorSyncPrompt.ts";
import { workEpicPromptTextFor } from "../src/api/prompts/workEpicPrompt.ts";
import { workFeedbackPromptTextFor } from "../src/api/prompts/workFeedbackPrompt.ts";
import { workLooseQuestsPromptTextFor } from "../src/api/prompts/workLooseQuestsPrompt.ts";
import { workQuestPromptTextFor } from "../src/api/prompts/workQuestPrompt.ts";

/**
 * A run that pushes on the fast checks alone leaves its end-to-end reds to
 * the landing stack, where they cost every branch a round (#Q5912).
 */
describe("the pre-push gate covers the end-to-end specs (#Q5912)", () => {
  it("is in every prompt that lands a branch, with and without Lore CI", ({
    expect,
  }) => {
    for (const textFor of [
      workQuestPromptTextFor,
      workEpicPromptTextFor,
      workFeedbackPromptTextFor,
      workLooseQuestsPromptTextFor,
      dependencyUpdatePromptTextFor,
      vendorSyncPromptTextFor,
    ]) {
      for (const context of [
        {},
        { codeProvider: "lore" as const, hasCiPipelines: true },
      ]) {
        const text = textFor(context);
        expect(text).toContain("never the last check before a push");
        expect(text).toContain(
          "run by name the end-to-end specs that cover what the change touches",
        );
      }
    }
  });

  it("writes what did not run on the quests, or in the reply without one", ({
    expect,
  }) => {
    expect(landingRule({ base: "main", quests: "the quest" })).toContain(
      "say on the quest (`quest_comment_add`) which ones ran and which did not",
    );
    expect(landingRule({ base: "main" })).toContain(
      "say in your reply which ones ran and which did not",
    );
  });
});
