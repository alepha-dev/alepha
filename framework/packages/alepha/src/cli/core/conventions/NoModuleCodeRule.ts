import {
  type ConventionFile,
  ConventionRule,
  type ConventionRuleFinding,
} from "./ConventionRule.ts";

/**
 * `no-module-code`: refuses a module-level `const`, `let`, `var` or function
 * declaration, exported or not, in a service-shaped file.
 *
 * A helper beside a class cannot be substituted through the container, so a
 * test cannot replace it and a subclass cannot override it. On the class, as
 * a `protected` member, it can.
 *
 * Service-shaped means under a directory named in {@link directories}:
 * `services`, `providers`, `controllers`, `jobs`, `commands` and `tasks` by
 * default, all of them DI classes whose members a test substitutes.
 * `schemas/`, `entities/`, `atoms/`, `errors/`, `primitives/`, `types/`,
 * `interfaces/`, `constants/`, `helpers/`, `components/`, `hooks/` and
 * `templates/` are skipped even when nested inside a service-shaped parent
 * directory (for example `api/jobs/entities/jobExecutions.ts`), and barrel
 * files (`index.ts`, `index.browser.ts`, ...) are skipped too. Under
 * `components/`, `hooks/` or `templates/`, a subfolder names a feature, not a
 * kind of file: `web/components/tasks/TaskRow.tsx` is a component, and is
 * skipped, while `web/services/` is read. A project that keeps services in other directories registers a subclass that extends the
 * list.
 *
 * Edge decisions:
 *
 * - The predicate is a declaration at the top level of the module. A second
 *   class, an `enum`, a `type` or an `interface` is not reported, and neither
 *   is `declare const` (it emits nothing).
 * - Code inside a string (a template literal holding generated source) is not
 *   code in the parsed tree, so it is never a finding.
 * - Tests are out of scope.
 */
export class NoModuleCodeRule extends ConventionRule {
  public readonly id = "no-module-code";
  public readonly description =
    "Code outside the class cannot be substituted through the container.";
  public readonly fix =
    "Move it onto the class as a protected member, so a test or a subclass can replace it.";

  /**
   * The directory names whose files hold services. Extend it in a subclass.
   */
  protected readonly directories: string[] = [
    "services",
    "providers",
    "controllers",
    "jobs",
    "commands",
    "tasks",
  ];

  /**
   * Subdirectories that hold declarations by design even when nested under a
   * service-shaped directory (such as `api/jobs/entities/*`).
   */
  protected readonly excludedLeafDirectories: string[] = [
    "schemas",
    "entities",
    "atoms",
    "errors",
    "primitives",
    "types",
    "interfaces",
    "constants",
    "helpers",
    "components",
    "hooks",
    "templates",
  ];

  /**
   * Directories under which nothing is a service, whatever the subfolders are
   * called: `components/tasks/` is the feature "tasks", not background tasks.
   */
  protected readonly excludedRootDirectories: string[] = [
    "components",
    "hooks",
    "templates",
  ];

  public appliesTo(relativePath: string): boolean {
    if (this.isTestPath(relativePath)) {
      return false;
    }
    if (/(^|\/)index(\.[^/]+)?\.tsx?$/.test(relativePath)) {
      return false;
    }
    const segments = relativePath.split("/").slice(0, -1);
    // From the last `src/` on: a workspace may itself be called `components`.
    const source = segments.slice(segments.lastIndexOf("src") + 1);
    if (source.some((it) => this.excludedRootDirectories.includes(it))) {
      return false;
    }
    let lastMatch = -1;
    for (let i = 0; i < segments.length; i++) {
      if (this.directories.includes(segments[i])) {
        lastMatch = i;
      }
    }
    if (lastMatch === -1) {
      return false;
    }
    const trailing = segments.slice(lastMatch + 1);
    return !trailing.some((segment) =>
      this.excludedLeafDirectories.includes(segment),
    );
  }

  public check(file: ConventionFile, program: any): ConventionRuleFinding[] {
    const findings: ConventionRuleFinding[] = [];
    for (const statement of program?.body ?? []) {
      const declaration =
        statement.type === "ExportNamedDeclaration"
          ? statement.declaration
          : statement;
      if (!declaration || declaration.declare) {
        continue;
      }
      if (declaration.type === "VariableDeclaration") {
        const names = declaration.declarations
          .map((it: any) => it.id?.name)
          .filter(Boolean)
          .join(", ");
        findings.push(
          this.at(
            file,
            statement,
            `Module-level ${declaration.kind}${names ? ` ${names}` : ""} beside the class: it cannot be substituted through the container.`,
          ),
        );
      } else if (declaration.type === "FunctionDeclaration") {
        findings.push(
          this.at(
            file,
            statement,
            `Module-level function${declaration.id?.name ? ` ${declaration.id.name}` : ""} beside the class: it cannot be substituted through the container.`,
          ),
        );
      }
    }
    return findings;
  }
}
