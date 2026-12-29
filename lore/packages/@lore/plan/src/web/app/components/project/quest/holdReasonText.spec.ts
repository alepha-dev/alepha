import { describe, expect, it } from "vitest";

import { holdReasonText } from "./holdReasonText.ts";

describe("holdReasonText", () => {
  it("keeps every line, without the blank ones and the fences", () => {
    expect(
      holdReasonText(
        "## Waiting for:\n\n* release 1.8\n- the owner\n\n---\n```\nyarn v\n```",
      ),
    ).toBe("Waiting for:\n- release 1.8\n- the owner\nyarn v");
  });

  it("drops the marks of Markdown", () => {
    expect(
      holdReasonText(
        "> # **Blocked** by _the_ `release`, ~~not~~ [the docs](https://example.app/a_(b)) or <https://example.app/x>",
      ),
    ).toBe("Blocked by the release, not the docs or https://example.app/x");
  });

  it("keeps references, handles, names and comparisons as written", () => {
    expect(holdReasonText("#Q12 lands first, see [[#Q13]]")).toBe(
      "#Q12 lands first, see #Q13",
    );
    expect(holdReasonText("See [[#F12|the plan]]")).toBe("See the plan");
    const plain =
      "@jane_doe sets LORE_DEPLOY_TARGET when a < b and c > d, or 2 * 3 * 4";
    expect(holdReasonText(plain)).toBe(plain);
    for (const written of [
      "2*3 and 4*5",
      "src/**/*.ts and test/**/*.ts",
      "__init__.py",
      "https://example.app/a*b*c",
    ]) {
      expect(holdReasonText(written)).toBe(written);
    }
  });

  it("leaves what a code span holds alone", () => {
    expect(holdReasonText("Rename `__init__` and `[x](y)`, **now**")).toBe(
      "Rename __init__ and [x](y), now",
    );
    expect(holdReasonText("```waiting for the key```")).toBe(
      "waiting for the key",
    );
  });
});
