import { describe, expect, it } from "vitest";

import { ConventionRunner } from "../../services/ConventionRunner.ts";
import { checkFiles, lines } from "../fixtures/conventionHarness.ts";

const RULE = "no-to-throw-error";

describe("no-to-throw-error", () => {
  it("reports .toThrowError() in specs and test helpers", async () => {
    const report = await checkFiles(
      {
        "src/a.spec.ts": [
          'import { describe, it } from "vitest";',
          'describe("a", () => {',
          '  it("fails", ({ expect }) => {',
          "    expect(() => { throw new Error(); }).toThrowError();",
          '    expect(Promise.reject(new Error())).rejects.toThrowError("boom");',
          "  });",
          "});",
          "",
        ].join("\n"),
        "src/__tests__/helper.ts": [
          "export const check = (expect: any, fn: () => void) => {",
          "  expect(fn).toThrowError();",
          "};",
          "",
        ].join("\n"),
      },
      RULE,
    );
    expect(
      report.findings.map((finding) => [
        finding.file,
        finding.line,
        finding.rule,
      ]),
    ).toEqual([
      ["src/__tests__/helper.ts", 2, RULE],
      ["src/a.spec.ts", 4, RULE],
      ["src/a.spec.ts", 5, RULE],
    ]);
  });

  it("allows .toThrow() and computed access, and leaves non-test files alone", async () => {
    const report = await checkFiles(
      {
        "src/a.spec.ts": [
          'import { describe, it } from "vitest";',
          'describe("a", () => {',
          '  it("ok", ({ expect }) => {',
          "    expect(() => {}).toThrow();",
          '    const obj: any = {}; obj["toThrowError"]();',
          "  });",
          "});",
          "",
        ].join("\n"),
        "src/a.ts": "export const run = (x: any) => x.toThrowError();\n",
      },
      RULE,
    );
    expect(report.findings).toEqual([]);
  });

  it("honours an exemption with a reason, and reports one without", async () => {
    const report = await checkFiles(
      {
        "src/a.spec.ts": [
          'import { describe, it } from "vitest";',
          'describe("a", () => {',
          '  it("exempt", ({ expect }) => {',
          "    // alepha-allow no-to-throw-error: testing deprecated alias",
          "    expect(() => {}).toThrowError();",
          "    // alepha-allow no-to-throw-error",
          "    expect(() => {}).toThrowError();",
          "  });",
          "});",
          "",
        ].join("\n"),
      },
      RULE,
    );
    expect(lines(report)).toEqual([
      [6, ConventionRunner.ENGINE_IDS.noReason],
      [7, RULE],
    ]);
  });
});
