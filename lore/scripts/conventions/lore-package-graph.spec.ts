import { describe, it } from "vitest";

import { LorePackageGraph } from "./lore-package-graph.ts";

const exports = {
  core: ["api", "mcp", "web", "schemas", "testing"],
  plan: ["api", "mcp", "web", "schemas"],
  remember: ["api", "mcp", "web", "schemas"],
  ship: ["api", "mcp", "web", "schemas"],
  "plan-requirements": ["api", "mcp", "web", "schemas", "testing"],
  chat: ["api", "mcp", "web", "schemas"],
  prompts: ["api", "mcp", "web", "schemas"],
};

const graph = new LorePackageGraph(exports);

describe("LorePackageGraph", () => {
  it("allows a feature module to import core", ({ expect }) => {
    const source = [
      'import { LoreCoreApi } from "@lore/core/api";',
      'import { projectFixture } from "@lore/core/testing";',
      'import { Thing } from "./services/Thing.ts";',
    ].join("\n");

    expect(graph.check("packages/@lore/plan/src/api/index.ts", source)).toEqual(
      [],
    );
  });

  it("refuses a feature module importing another, naming the file, the import and the edge", ({
    expect,
  }) => {
    const violations = graph.check(
      "packages/@lore/remember/src/api/services/FolioService.ts",
      'import { QuestService } from "@lore/plan/api";',
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      "packages/@lore/remember/src/api/services/FolioService.ts",
    );
    expect(violations[0]).toContain('"@lore/plan/api"');
    expect(violations[0]).toContain("@lore/remember -> @lore/plan");
  });

  it("lets plan-requirements import core, plan, remember and ship (#E153)", ({
    expect,
  }) => {
    const source = [
      'import { LoreCoreApi } from "@lore/core/api";',
      'import { LorePlanApi } from "@lore/plan/api";',
      'import { LoreRememberApi } from "@lore/remember/api";',
      'import { LoreShipApi } from "@lore/ship/api";',
    ].join("\n");

    expect(
      graph.check("packages/@lore/plan-requirements/src/api/index.ts", source),
    ).toEqual([]);
  });

  it("refuses plan, remember and ship importing plan-requirements: the edge goes one way", ({
    expect,
  }) => {
    for (const from of ["plan", "remember", "build", "ship", "core"]) {
      const violations = graph.check(
        `packages/@lore/${from}/src/api/index.ts`,
        'import { LorePlanRequirementsApi } from "@lore/plan-requirements/api";',
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain(
        `@lore/${from} -> @lore/plan-requirements`,
      );
    }
  });

  it("lets build import core and nothing else (#E162, #E219)", ({ expect }) => {
    expect(
      graph.check(
        "packages/@lore/build/src/api/index.ts",
        'import { LoreCoreApi } from "@lore/core/api";',
      ),
    ).toEqual([]);
    for (const to of ["plan", "remember", "ship"]) {
      const violations = graph.check(
        "packages/@lore/build/src/api/index.ts",
        `import { Thing } from "@lore/${to}/api";`,
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain(`@lore/build -> @lore/${to}`);
    }
  });

  it("refuses core importing a feature module", ({ expect }) => {
    expect(
      graph.check(
        "packages/@lore/core/src/api/index.ts",
        'export { LorePlanApi } from "@lore/plan/api";',
      ),
    ).toHaveLength(1);
  });

  it("refuses a runtime import of another package's ./api from ./web", ({
    expect,
  }) => {
    const violations = graph.check(
      "packages/@lore/plan/src/web/QuestPage.tsx",
      'import { ProjectController } from "@lore/core/api";',
    );

    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("import type");
  });

  it("allows a type-only import of another package's ./api from ./web", ({
    expect,
  }) => {
    const source = [
      'import type { ProjectController } from "@lore/core/api";',
      'import { type ProjectMcp, type Other } from "@lore/core/mcp";',
      'import { projectSchema } from "@lore/core/schemas";',
      'import { LoreCoreWeb } from "@lore/core/web";',
    ].join("\n");

    expect(
      graph.check("packages/@lore/plan/src/web/QuestPage.tsx", source),
    ).toEqual([]);
  });

  it("refuses cross-package imports of ./web from src/api and src/mcp", ({
    expect,
  }) => {
    for (const file of [
      "packages/@lore/plan/src/api/controllers/QuestController.ts",
      "packages/@lore/plan/src/mcp/tools/QuestTools.ts",
    ]) {
      const violations = graph.check(
        file,
        'import { formatReference } from "@lore/core/web";',
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("@lore/core/schemas");
    }
  });

  it("refuses intra-package relative imports of src/web from src/api and src/mcp", ({
    expect,
  }) => {
    for (const file of [
      "packages/@lore/core/src/api/services/MentionNotifier.ts",
      "packages/@lore/remember/src/mcp/tools/FolioTools.ts",
    ]) {
      const violations = graph.check(
        file,
        'import { helper } from "../../web/app/services/helper.ts";',
      );
      expect(violations).toHaveLength(1);
      expect(violations[0]).toContain("src/schemas/");
    }
  });

  it("refuses self-package @lore/<same>/web from server code and @lore/<same>/api at runtime from web", ({
    expect,
  }) => {
    const serverViolations = graph.check(
      "packages/@lore/core/src/api/services/MentionNotifier.ts",
      'import { helper } from "@lore/core/web";',
    );
    expect(serverViolations).toHaveLength(1);
    expect(serverViolations[0]).toContain("@lore/core/schemas");

    const webViolations = graph.check(
      "packages/@lore/core/src/web/app/Page.tsx",
      'import { ProjectService } from "@lore/core/api";',
    );
    expect(webViolations).toHaveLength(1);
    expect(webViolations[0]).toContain("import type");
  });

  it("allows server code to import shared helpers from ./schemas", ({
    expect,
  }) => {
    const source = [
      'import { formatReference } from "@lore/core/schemas";',
      'import { folioMarkdownExport } from "../../schemas/folioMarkdownExport.ts";',
    ].join("\n");

    expect(
      graph.check(
        "packages/@lore/remember/src/api/services/FolioBundleWriter.ts",
        source,
      ),
    ).toEqual([]);
  });

  it("refuses a deep import past a package's exports", ({ expect }) => {
    expect(
      graph.check(
        "packages/@lore/ship/src/api/AppService.ts",
        'import { ProjectService } from "@lore/core/src/api/services/ProjectService.ts";',
      ),
    ).toHaveLength(1);
  });

  it("refuses an import of the app, by name or by path, and `@/`", ({
    expect,
  }) => {
    const source = [
      'import type { QuestController } from "lore/api/controllers/QuestController";',
      'import { LoreApi } from "../../../../../apps/lore/src/api/index.ts";',
      'import { I18n } from "@/web/app/services/I18n.ts";',
      'const lazy = () => import("../../../plan/src/web/index.ts");',
    ].join("\n");

    expect(
      graph.check("packages/@lore/core/src/web/index.ts", source),
    ).toHaveLength(4);
  });

  it("ignores files outside packages/@lore", ({ expect }) => {
    expect(
      graph.check(
        "apps/lore/src/main.server.ts",
        'import { LorePlanApi } from "@lore/plan/api";',
      ),
    ).toEqual([]);
  });
});
