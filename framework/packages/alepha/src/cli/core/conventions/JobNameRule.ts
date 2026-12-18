import {
  type ConventionFile,
  ConventionRule,
  type ConventionRuleFinding,
} from "./ConventionRule.ts";

/**
 * `job-name`: every `$job({ ... })` names itself with a string literal in
 * `[system.]<domain>.<action>` lowercase kebab-case, with `system.` reserved
 * for framework packages.
 *
 * The name is a job's identity in `job_executions`, so every later fix is a
 * rename that loses history. By default, {@link isFrameworkPath} returns
 * `false` so every `$job` in an application (or in application-scoped
 * workspace packages) is checked as application code and refuses `system.`.
 * A framework monorepo registers a subclass overriding {@link isFrameworkPath}
 * (and optionally {@link checkJob}) to require `system.` and a `timeout` on
 * framework packages.
 *
 * Edge decisions:
 *
 * - Only `$job({ ... })` calls whose first argument is an object literal are
 *   inspected. Comments, JSDoc examples and strings are ignored by the parser.
 * - Tests are out of scope (`*.spec.*`, `*.test.*`, `__tests__/`, `test/`,
 *   `tests/`, `e2e/`, `fixtures/`).
 */
export class JobNameRule extends ConventionRule {
  public static readonly JOB_NAME =
    /^(system\.)?[a-z0-9]+(-[a-z0-9]+)*\.[a-z0-9]+(-[a-z0-9]+)*$/;

  public readonly id = "job-name";
  public readonly description =
    "A $job must declare a literal name in <domain>.<action> lowercase kebab-case.";
  public readonly fix =
    'Declare name: "<domain>.<action>" in lowercase kebab-case; reserve system. for framework packages.';

  public appliesTo(relativePath: string): boolean {
    return !this.isTestPath(relativePath);
  }

  public check(file: ConventionFile, program: any): ConventionRuleFinding[] {
    const findings: ConventionRuleFinding[] = [];
    const framework = this.isFrameworkPath(file.relativePath);

    this.walk(program, (node) => {
      if (
        node.type !== "CallExpression" ||
        node.callee?.type !== "Identifier" ||
        node.callee.name !== "$job"
      ) {
        return;
      }
      const config = node.arguments?.[0];
      if (config?.type !== "ObjectExpression") {
        return;
      }

      const nameProp = this.findProperty(config, "name");
      const name = this.readStringLiteral(nameProp?.value);

      if (name === undefined) {
        findings.push(
          this.at(
            file,
            nameProp ?? node,
            'Job has no string literal name; write name: "<domain>.<action>".',
          ),
        );
        return;
      }

      if (!JobNameRule.JOB_NAME.test(name)) {
        findings.push(
          this.at(
            file,
            nameProp,
            `'${name}' is not <domain>.<action> in lowercase kebab-case.`,
          ),
        );
      } else if (framework && !name.startsWith("system.")) {
        findings.push(
          this.at(
            file,
            nameProp,
            `'${name}' ships from a framework package and must be system.<domain>.<action>.`,
          ),
        );
      } else if (!framework && name.startsWith("system.")) {
        findings.push(
          this.at(
            file,
            nameProp,
            `'${name}' is an application job; system. is reserved for framework packages.`,
          ),
        );
      }

      findings.push(...this.checkJob(file, node, config, name, framework));
    });

    return findings;
  }

  /**
   * Whether a path ships framework code whose jobs must carry the `system.`
   * prefix. Returns `false` by default so application code refuses `system.`.
   */
  protected isFrameworkPath(_relativePath: string): boolean {
    return false;
  }

  /**
   * Extension hook for repository subclasses (such as requiring `timeout` on
   * framework `system.*` jobs).
   */
  protected checkJob(
    _file: ConventionFile,
    _call: any,
    _config: any,
    _name: string,
    _isFramework: boolean,
  ): ConventionRuleFinding[] {
    return [];
  }

  /**
   * Find a non-computed property by key on an `ObjectExpression`.
   */
  protected findProperty(config: any, key: string): any {
    for (const prop of config.properties ?? []) {
      if (prop?.type !== "Property" || prop.computed) {
        continue;
      }
      if (
        (prop.key?.type === "Identifier" && prop.key.name === key) ||
        (prop.key?.type === "Literal" && prop.key.value === key)
      ) {
        return prop;
      }
    }
    return undefined;
  }

  /**
   * Extract a static string literal (single/double quoted, or a template
   * literal with no interpolations).
   */
  protected readStringLiteral(node: any): string | undefined {
    if (node?.type === "Literal" && typeof node.value === "string") {
      return node.value;
    }
    if (
      node?.type === "TemplateLiteral" &&
      node.expressions?.length === 0 &&
      node.quasis?.length === 1
    ) {
      return node.quasis[0]?.value?.cooked;
    }
    return undefined;
  }
}
