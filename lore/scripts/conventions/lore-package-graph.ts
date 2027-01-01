import { dirname, join, normalize } from "node:path";

/**
 * Which `@lore` package may import which, and how.
 *
 * `apps/lore` was split into Alepha modules (#E75, folio #F1356), one per
 * pillar since #E143 and #E162:
 *
 * | package     | is               | may import  |
 * |-------------|------------------|-------------|
 * | `core`      | the glue         | nothing     |
 * | `plan`      | Lore as Jira     | `core`      |
 * | `remember`  | Lore as Obsidian | `core`      |
 * | `ship`      | Lore as Vercel   | `core`      |
 * | `plan-requirements` | Plan's Requirements | `core`, `plan`, `remember`, `ship` |
 * | `chat`      | Lore Chat        | `core`      |
 * | `prompts`   | Lore Prompts     | `core`      |
 *
 * A feature module never imports another one. A feature that spans two of
 * them (an epic files folios, an error is forwarded to a quest, a release
 * lists its artifacts) goes through a core registry or a core link. The table
 * is {@link LorePackageGraph.GRAPH}; changing the direction is a one-line edit
 * there, and nowhere else.
 *
 * Beyond the graph, every import out of a package file obeys these rules:
 *
 * - **No deep import.** Another package is reached through a subpath its
 *   `exports` declares (`@lore/core/api`), never a file inside it.
 * - **`./web` stays browser-safe.** A file under `src/web` imports another
 *   package's `./api` or `./mcp` as `import type` only: a runtime import
 *   would bundle that package's server into the browser.
 * - **`./api` and `./mcp` never reach `./web`.** Neither a cross-package
 *   `@lore/<pkg>/web` import nor a relative path into `src/web/` is allowed:
 *   shared isomorphic helpers live under `src/schemas/` (`./schemas`).
 * - **`src/view` is a closed list** (#E275). A view an MCP host shows is one
 *   document sent whole on each read, in a frame with no router and no
 *   container: at run time it imports {@link LorePackageGraph.VIEW_IMPORTS},
 *   another package's `./view`, and files of its own package outside
 *   `src/api`, `src/mcp` and the `src/schemas` barrel, which brings Zod.
 *   Anything else is `import type`. `./api` and `./mcp` reach a view through
 *   `import()` only, or React would be in the server.
 * - **No package imports an app.** Neither `lore` (the app's own package
 *   name) nor a relative path out of the package.
 * - **No `@/`.** Vite reads the alias from `apps/lore/tsconfig.json` only, so
 *   a `@/` inside a package silently resolves into `apps/lore/src`.
 *
 * Read by `scripts/check-conventions.ts`; specified by
 * `scripts/conventions/lore-package-graph.spec.ts`.
 */
export class LorePackageGraph {
  /**
   * The allowed edges: each package, and the packages it may import.
   */
  public static readonly GRAPH: Record<string, string[]> = {
    core: [],
    plan: ["core"],
    remember: ["core"],
    // Build, the fourth pillar (#E162, #E219): native git hosting.
    build: ["core"],
    ship: ["core"],
    // Plan's Requirements (#E153): the first package with sibling edges,
    // because it writes Ship's errors, reads Ship's telemetry and Remember's
    // folio revisions. One way only: none of the three imports it, and what
    // they ask of it goes through a registry or a hook it subscribes to.
    "plan-requirements": ["core", "plan", "remember", "ship"],
    // Chat (#E161): core only. The agent that answers in a room is the
    // app's, registered on chat's responder registry.
    chat: ["core"],
    // Prompts (#E175): core only, and nothing imports it. Plan, Ship and
    // Requirements contribute prompts through core's contract
    // (`PromptRegistry`, `AgentJobs`), which this package fills.
    prompts: ["core"],
  };

  /**
   * The subpaths whose runtime values a `src/web` file may not import from
   * another package.
   */
  public static readonly SERVER_SUBPATHS = ["api", "mcp"];

  /**
   * What a `src/view` file may import at run time, beside `@lore/<pkg>/view`
   * and its own package's files. Each one is small, and reaches neither the
   * router, the container nor Zod.
   */
  public static readonly VIEW_IMPORTS = [
    "react",
    "alepha/mcp/view",
    "@alepha/ui/view",
    "@alepha/ui/view.css",
    "lucide-react",
    "react-markdown",
    "remark-gfm",
  ];

  /**
   * Every static `import`/`export … from`, every side-effect `import "…"` and
   * every dynamic `import()`. Group 1 is the clause between the keyword and
   * `from`, group 2 the specifier of a static form, group 3 that of a
   * side-effect or dynamic one.
   */
  protected static readonly IMPORT =
    /(?:^|[\s;])(?:import|export)\s+([^;"']*?)\s*from\s*["']([^"']+)["']|(?:^|[^\w.])import\s*\(?\s*["']([^"']+)["']/g;

  /**
   * Each package's export subpaths without the leading `./` (`api`, `web`,
   * `testing`...), as its `package.json` declares them.
   */
  protected readonly exports: Record<string, string[]>;

  constructor(exports: Record<string, string[]>) {
    this.exports = exports;
  }

  /**
   * The package a repository path belongs to, or `undefined` when it is not
   * code of a `@lore` package: its `src/` and `test/`. A workspace's own
   * tooling (`vitest.config.ts`) reaches the repository's `scripts/` and is
   * not a module.
   */
  public packageOf(file: string): string | undefined {
    const match = /^packages\/@lore\/([^/]+)\/(?:src|test)\//.exec(file);
    return match?.[1];
  }

  /**
   * Every refusal for one file, each naming the file, the import and the
   * edge. Empty when the file is not in a `@lore` package or obeys the rule.
   */
  public check(file: string, source: string): string[] {
    const from = this.packageOf(file);
    if (!from) {
      return [];
    }

    const isWeb = file.startsWith(`packages/@lore/${from}/src/web/`);
    const isView = file.startsWith(`packages/@lore/${from}/src/view/`);
    const isServer =
      file.startsWith(`packages/@lore/${from}/src/api/`) ||
      file.startsWith(`packages/@lore/${from}/src/mcp/`);
    const violations: string[] = [];
    const refuse = (specifier: string, why: string) =>
      violations.push(`  ${file}\n    → "${specifier}": ${why}`);

    for (const match of source.matchAll(LorePackageGraph.IMPORT)) {
      const clause = match[1];
      const specifier = match[2] ?? match[3];
      if (!specifier) {
        continue;
      }
      const typeOnly = clause !== undefined && this.isTypeOnly(clause);
      const dynamic = /\bimport\s*\(/.test(match[0]);

      if (specifier.startsWith("@/")) {
        refuse(
          specifier,
          "`@/` resolves into apps/lore/src from a package; import relatively inside the package, or `@lore/<pkg>/<subpath>` across packages",
        );
        continue;
      }

      if (specifier === "lore" || specifier.startsWith("lore/")) {
        refuse(
          specifier,
          `@lore/${from} -> apps/lore: no package imports an app`,
        );
        continue;
      }

      const target = specifier.startsWith(".")
        ? normalize(join(dirname(file), specifier))
        : undefined;
      if (isView && !typeOnly && !this.isViewImport(from, specifier, target)) {
        refuse(
          specifier,
          `a file of src/view imports at run time ${LorePackageGraph.VIEW_IMPORTS.join(", ")}, @lore/<pkg>/view, and its own package's files outside src/api, src/mcp and the src/schemas barrel; make it \`import type\`, or move what it needs`,
        );
        continue;
      }
      if (isServer && !dynamic && this.isViewTarget(from, specifier, target)) {
        refuse(
          specifier,
          `@lore/${from} server code (src/api, src/mcp) reaches a view through import() only, inside a tool's \`ui.view\`; a static import puts React in the server`,
        );
        continue;
      }

      if (target !== undefined) {
        if (!target.startsWith(`packages/@lore/${from}/`)) {
          refuse(
            specifier,
            `a relative path out of @lore/${from}; another package is imported by its name, and an app never`,
          );
        } else if (
          isServer &&
          (target === `packages/@lore/${from}/src/web` ||
            target.startsWith(`packages/@lore/${from}/src/web/`))
        ) {
          refuse(
            specifier,
            `@lore/${from} server code (src/api, src/mcp) must not import src/web; move shared isomorphic helpers into src/schemas/`,
          );
        }
        continue;
      }

      const named = /^@lore\/([^/]+)(?:\/(.*))?$/.exec(specifier);
      if (!named) {
        continue;
      }
      const [, to, subpath] = named;
      if (to === from) {
        if (
          isWeb &&
          !typeOnly &&
          subpath &&
          LorePackageGraph.SERVER_SUBPATHS.includes(subpath)
        ) {
          refuse(
            specifier,
            `@lore/${from} web -> @lore/${to}/${subpath} at runtime; web code imports ./${subpath} as \`import type\` only, and takes runtime values from ./schemas or ./web`,
          );
        }
        if (isServer && subpath === "web") {
          refuse(
            specifier,
            `@lore/${from} server code (src/api, src/mcp) -> @lore/${to}/web; import shared isomorphic helpers from @lore/${to}/schemas instead`,
          );
        }
        continue;
      }

      if (!(to in this.exports)) {
        refuse(specifier, `@lore/${to} is not a @lore package`);
        continue;
      }

      if (!LorePackageGraph.GRAPH[from]?.includes(to)) {
        refuse(
          specifier,
          `@lore/${from} -> @lore/${to} is not an edge of the graph; a feature module imports @lore/core only, and a feature spanning two modules goes through a core registry or link`,
        );
        continue;
      }

      if (!subpath || !this.exports[to].includes(subpath)) {
        refuse(
          specifier,
          `@lore/${to} exports ${this.exports[to].map((s) => `./${s}`).join(", ")}; import through one of them, never past them`,
        );
        continue;
      }

      if (
        isWeb &&
        !typeOnly &&
        LorePackageGraph.SERVER_SUBPATHS.includes(subpath)
      ) {
        refuse(
          specifier,
          `@lore/${from} web -> @lore/${to}/${subpath} at runtime; web code imports ./${subpath} as \`import type\` only, and takes runtime values from ./schemas or ./web`,
        );
      }

      if (isServer && subpath === "web") {
        refuse(
          specifier,
          `@lore/${from} server code (src/api, src/mcp) -> @lore/${to}/web; import shared isomorphic helpers from @lore/${to}/schemas instead`,
        );
      }
    }

    return violations;
  }

  /**
   * Whether a `src/view` file may import this at run time. A path out of the
   * package and an edge the graph lacks pass here, and are refused by the
   * rules that name them.
   */
  protected isViewImport(
    from: string,
    specifier: string,
    target: string | undefined,
  ): boolean {
    if (target !== undefined) {
      const src = `packages/@lore/${from}/src`;
      return !(
        [`${src}/api`, `${src}/mcp`].some(
          (it) => target === it || target.startsWith(`${it}/`),
        ) || [`${src}/schemas`, `${src}/schemas/index.ts`].includes(target)
      );
    }
    return (
      LorePackageGraph.VIEW_IMPORTS.includes(specifier) ||
      /^@lore\/[^/]+\/view$/.test(specifier)
    );
  }

  /**
   * Whether an import names a view: a file of the package's `src/view`, or
   * any package's `./view`.
   */
  protected isViewTarget(
    from: string,
    specifier: string,
    target: string | undefined,
  ): boolean {
    const view = `packages/@lore/${from}/src/view`;
    return target !== undefined
      ? target === view || target.startsWith(`${view}/`)
      : /^@lore\/[^/]+\/view$/.test(specifier);
  }

  /**
   * Whether an import clause brings in types only: `import type {…}`,
   * `export type {…}`, or a braced list where every specifier says `type`.
   */
  protected isTypeOnly(clause: string): boolean {
    if (/^type\s/.test(clause)) {
      return true;
    }
    const braced = /^\{([^}]*)\}$/.exec(clause.trim());
    if (!braced) {
      return false;
    }
    const names = braced[1]
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean);
    return names.length > 0 && names.every((name) => /^type\s/.test(name));
  }
}
