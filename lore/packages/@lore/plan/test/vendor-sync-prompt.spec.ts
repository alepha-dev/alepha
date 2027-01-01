import { describe, it } from "vitest";

import { dependencyUpdatePromptText } from "../src/api/prompts/dependencyUpdatePrompt.ts";
import { vendorSyncPromptText } from "../src/api/prompts/vendorSyncPrompt.ts";

/**
 * `.vendor` has one writer (#Q6828): `vendor-sync` moves it, and
 * `dependency-update` puts back what its package manager rewrote there.
 */
describe("the prompts that meet a vendored source (#Q6828)", () => {
  const section = (text: string, title: string): string =>
    text.split(`\n## ${title}\n`)[1]?.split("\n## ")[0] ?? "";

  it("ends with one line and no quest when the tag of alepha.config.ts has nothing newer", ({
    expect,
  }) => {
    const check = section(vendorSyncPromptText, "Is there something to sync?");
    expect(check).toContain("in `vendor()` of `alepha.config.ts`");
    expect(check).toContain("git clone --bare --filter=tree:0");
    expect(check).toContain("it never goes backwards");
    expect(check).toContain("end with one line");
    expect(check).toContain("**File no quest.**");
    // The quest is filed after both checks, never before.
    expect(
      vendorSyncPromptText.indexOf("File the run's quest"),
    ).toBeGreaterThan(vendorSyncPromptText.indexOf("## Local patches"));
  });

  it("stops on local patches, files them for the owner once, and never forces", ({
    expect,
  }) => {
    const patches = section(vendorSyncPromptText, "Local patches");
    expect(patches).toContain("alepha vendor diff");
    expect(patches).toContain("**stop there and sync nothing**");
    expect(patches).toContain("tagged `needs-answer`");
    expect(patches).toContain("When it lists the same patches, file nothing");
    expect(patches).toContain("**Never pass `--force`**");
    expect(vendorSyncPromptText).not.toContain("vendor sync --force");
  });

  it("never edits .vendor nor what the project follows", ({ expect }) => {
    expect(vendorSyncPromptText).toContain(
      "**Never edit a file under `.vendor`**",
    );
    expect(vendorSyncPromptText).toContain("**Never change `tag`");
    expect(section(vendorSyncPromptText, "Deliver")).toContain(
      "push nothing: complete the quest with its objective waived",
    );
  });

  it("has dependency-update restore the vendored manifests and commit nothing there", ({
    expect,
  }) => {
    expect(section(dependencyUpdatePromptText, "Choose")).toContain(
      "**Leave what only `.vendor` asks for**",
    );
    expect(section(dependencyUpdatePromptText, "Update")).toContain(
      "`git checkout -- ':(glob).vendor/**/package.json'`, then install again",
    );
    expect(section(dependencyUpdatePromptText, "Deliver")).toContain(
      "`git status` shows nothing under `.vendor`",
    );
  });
});
