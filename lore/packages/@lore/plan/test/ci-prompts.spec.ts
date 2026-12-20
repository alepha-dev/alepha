import { describe, it } from "vitest";

import { landingRule } from "../src/api/prompts/landingRule.ts";
import { landPromptTextFor } from "../src/api/prompts/landPrompt.ts";

describe("Lore CI built-in prompt rendering (#Q5509)", () => {
  it("instructs agents to use ci_run on Lore Git repos with enabled pull_request pipelines", ({
    expect,
  }) => {
    const landing = landingRule({
      base: "main",
      codeProvider: "lore",
      hasCiPipelines: true,
    });
    expect(landing).toContain("ci_run");
    expect(landing).toContain("ci_run_get");
    expect(landing).toContain("ci_job_logs");
    expect(landing).not.toContain("gh pr checks");

    const land = landPromptTextFor({
      codeProvider: "lore",
      hasCiPipelines: true,
    });
    expect(land).toContain("ci_run");
    expect(land).toContain("ci_run_get");
    expect(land).not.toContain("gh pr checks");
  });

  it("keeps local-check verification wording on Lore Git repos without enabled pull_request pipelines", ({
    expect,
  }) => {
    const landing = landingRule({
      base: "main",
      codeProvider: "lore",
      hasCiPipelines: false,
    });
    expect(landing).toContain("alepha verify");
    expect(landing).not.toContain("ci_run");

    const land = landPromptTextFor({
      codeProvider: "lore",
      hasCiPipelines: false,
    });
    expect(land).toContain("alepha verify");
    expect(land).not.toContain("ci_run");
  });
});
