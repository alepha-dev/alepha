import { describe, it } from "vitest";

import { dependencyUpdatePromptTextFor } from "../src/api/prompts/dependencyUpdatePrompt.ts";
import { landingRule } from "../src/api/prompts/landingRule.ts";
import { landPromptTextFor } from "../src/api/prompts/landPrompt.ts";
import { vendorSyncPromptTextFor } from "../src/api/prompts/vendorSyncPrompt.ts";
import { workEpicPromptTextFor } from "../src/api/prompts/workEpicPrompt.ts";
import { workFeedbackPromptTextFor } from "../src/api/prompts/workFeedbackPrompt.ts";
import { workLooseQuestsPromptTextFor } from "../src/api/prompts/workLooseQuestsPrompt.ts";
import { workQuestPromptTextFor } from "../src/api/prompts/workQuestPrompt.ts";

const WORK = [
  workQuestPromptTextFor,
  workEpicPromptTextFor,
  workFeedbackPromptTextFor,
  workLooseQuestsPromptTextFor,
  dependencyUpdatePromptTextFor,
  vendorSyncPromptTextFor,
];

/**
 * The prompts name the project's `verify` command from `lore.json`
 * (#Q5851), and keep the fallback wording without one.
 */
describe("prompts name lore.json's verify command (#Q5851)", () => {
  it("names the command in every work prompt, its rules and the land prompt", ({
    expect,
  }) => {
    const context = {
      codeProvider: "lore" as const,
      verifyCommand: "yarn alepha verify --ci",
    };
    for (const textFor of WORK) {
      const text = textFor(context);
      expect(text).toContain("`yarn alepha verify --ci`");
      expect(text).not.toContain("`alepha verify`");
    }
    const land = landPromptTextFor(context);
    expect(land).toContain("`yarn alepha verify --ci`");
    expect(land).toContain("`ci_run` of pipeline `verify`");
    expect(land).toContain("no passing `verify` status");
    expect(land).not.toContain("`alepha verify`");
    expect(landingRule({ base: "main", ...context })).toContain(
      "`ci_run` of pipeline `verify`",
    );
  });

  it("keeps today's wording without a lore.json verify", ({ expect }) => {
    for (const textFor of WORK) {
      const text = textFor({ codeProvider: "lore" });
      expect(text).toContain("`alepha verify`");
      expect(text).not.toContain("lore.json");
    }
    expect(landPromptTextFor({ codeProvider: "github" })).toContain(
      "`alepha verify`",
    );
  });

  it("waits on lore/land as long as the verify jobs may take (#Q6588)", ({
    expect,
  }) => {
    const context = { codeProvider: "lore" as const, verifyCommand: "yarn v" };
    const minutes = (verifyMinutes?: number) => [
      ...new Set(
        landPromptTextFor({ ...context, verifyMinutes }).match(
          /at most \d+ minutes per round/g,
        ),
      ),
    ];
    expect(minutes()).toEqual(["at most 20 minutes per round"]);
    expect(minutes(70)).toEqual(["at most 70 minutes per round"]);
    // Never less than the wait it had.
    expect(minutes(5)).toEqual(["at most 20 minutes per round"]);
  });
});
