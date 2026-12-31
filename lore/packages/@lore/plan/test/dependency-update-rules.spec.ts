import { describe, it } from "vitest";

import { dependencyUpdatePromptText } from "../src/api/prompts/dependencyUpdatePrompt.ts";

/**
 * A project's rules folio is added after the prompt's words and wins over
 * them. What a rule may change is said in Choose alone, so no other section
 * states the opposite (#Q6673).
 */
describe("dependency-update leaves room for a project's own rules (#Q6673)", () => {
  const section = (title: string): string =>
    dependencyUpdatePromptText.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ??
    "";

  it("says which versions to take in Choose, and nowhere else", ({
    expect,
  }) => {
    expect(section("Choose")).toContain("**Patch and minor only.**");
    const rest = dependencyUpdatePromptText.replace(section("Choose"), "");
    expect(rest).not.toMatch(/patch and minor|major/i);
    expect(section("The quest")).toContain('"Updates applied, checks green"');
  });

  it("asks for one commit per quest, each named and completed", ({
    expect,
  }) => {
    expect(dependencyUpdatePromptText).not.toContain("as one commit");
    expect(section("The quest")).toContain("one commit per quest");
    // With no rule asking for more, the run files one quest, so one commit.
    expect(section("The quest")).toContain("file the run's quest");
    expect(section("Deliver")).toContain("each quest of the run");
  });

  it("says what to fix in Choose, and the update step follows it", ({
    expect,
  }) => {
    expect(section("Choose")).toContain("when the fix is small and obvious");
    expect(section("Update")).toContain("as Choose says");
    expect(section("Update")).not.toContain("small and obvious");
  });

  it("moves a resolution that repeats an updated version, and leaves a pin alone", ({
    expect,
  }) => {
    expect(section("The package manager")).toContain(
      "repeats the version of a package this run updates moves with it",
    );
    expect(section("Choose")).toContain(
      "**Leave alone what is pinned on purpose**",
    );
  });
});
