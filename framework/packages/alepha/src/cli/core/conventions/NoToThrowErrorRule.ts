import {
  type ConventionFile,
  ConventionRule,
  type ConventionRuleFinding,
} from "./ConventionRule.ts";

/**
 * `no-to-throw-error`: refuses `.toThrowError(...)` in test code, the
 * deprecated Vitest alias of `.toThrow(...)`.
 *
 * The two are one matcher. `vitest/no-alias-methods` only sees an `expect`
 * imported from Vitest and misses every spec that takes `expect` from the
 * test fixture (`it("...", ({ expect }) => ...)`), so this rule catches all
 * of them on the AST.
 *
 * Reads test code only: `*.spec.*`, `*.test.*` and anything under
 * `__tests__/`, `test/`, `tests/`, `e2e/` or `fixtures/`.
 */
export class NoToThrowErrorRule extends ConventionRule {
  public readonly id = "no-to-throw-error";
  public readonly description =
    "toThrowError() is a deprecated Vitest alias of toThrow().";
  public readonly fix = "Replace .toThrowError(...) with .toThrow(...).";

  public appliesTo(relativePath: string): boolean {
    return this.isTestPath(relativePath);
  }

  public check(file: ConventionFile, program: any): ConventionRuleFinding[] {
    const findings: ConventionRuleFinding[] = [];
    this.walk(program, (node) => {
      const callee = node.type === "CallExpression" ? node.callee : undefined;
      if (
        callee?.type === "MemberExpression" &&
        !callee.computed &&
        callee.property?.type === "Identifier" &&
        callee.property.name === "toThrowError"
      ) {
        findings.push(this.at(file, callee.property));
      }
    });
    return findings;
  }
}
