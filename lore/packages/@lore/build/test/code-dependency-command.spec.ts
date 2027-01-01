import { describe, it } from "vitest";

import type { CodeDependencyResource } from "../src/api/schemas/codeDependencySchema.ts";
import { codeDependencyCommand } from "../src/web/app/components/project/code/dependencies/codeDependencyCommand.ts";

const dependency = (
  name: string,
  range: string,
  manifests: string[],
): CodeDependencyResource => ({
  name,
  installed: "1.0.0",
  update: "major",
  latest: "2.1.0",
  usedIn: manifests.map((manifest) => ({ manifest, range, dev: false })),
});

const PACKAGES = [
  dependency("@acme/a", "^1.0.0", ["package.json", "apps/web/package.json"]),
  dependency("b", "~1.0.0", ["apps/web/package.json"]),
  dependency("c", "1.0.0", ["apps/web/package.json"]),
];

describe("codeDependencyCommand (#Q6657)", () => {
  it("speaks each package manager's own language", ({ expect }) => {
    expect(codeDependencyCommand("yarn", PACKAGES)).toBe(
      "yarn up '@acme/a@^2.1.0' 'b@~2.1.0' c@2.1.0",
    );
    expect(codeDependencyCommand("pnpm", PACKAGES)).toBe(
      "pnpm update -r '@acme/a@^2.1.0' 'b@~2.1.0' c@2.1.0",
    );
    expect(codeDependencyCommand("bun", PACKAGES)).toBe(
      "bun update --latest -r @acme/a b c",
    );
    expect(codeDependencyCommand("npm", PACKAGES)).toBe(
      [
        "npm install @acme/a@2.1.0",
        "npm install -w apps/web @acme/a@2.1.0",
        "npm install -w apps/web --save-prefix '~' b@2.1.0",
        "npm install -w apps/web --save-exact c@2.1.0",
      ].join(" && "),
    );
  });

  it("puts back the vendored manifests the update rewrites, npm aside (#Q6829)", ({
    expect,
  }) => {
    const [, b] = PACKAGES;
    const restore = "git checkout -- ':(glob).vendor/**/package.json'";
    const command = (
      manager: "yarn" | "pnpm" | "bun" | "npm",
      options = { vendors: true },
    ) => codeDependencyCommand(manager, [b!], options);
    expect(command("yarn")).toBe(
      `yarn up 'b@~2.1.0' && ${restore} && yarn install`,
    );
    expect(command("pnpm")).toBe(
      `pnpm update -r 'b@~2.1.0' && ${restore} && pnpm install`,
    );
    expect(command("bun")).toBe(
      `bun update --latest -r b && ${restore} && bun install`,
    );
    expect(command("npm")).toBe(
      "npm install -w apps/web --save-prefix '~' b@2.1.0",
    );
  });

  it("syncs the vendored source, after the packages (#Q6829)", ({ expect }) => {
    const sync = (manager: "yarn" | "pnpm" | "bun" | "npm") =>
      codeDependencyCommand(manager, [], { vendors: true, sync: true });
    expect(sync("yarn")).toBe("yarn alepha vendor sync");
    expect(sync("pnpm")).toBe("pnpm exec alepha vendor sync");
    expect(sync("bun")).toBe("bunx alepha vendor sync");
    expect(sync("npm")).toBe("npx alepha vendor sync");
    expect(
      codeDependencyCommand("yarn", [PACKAGES[2]!], {
        vendors: true,
        sync: true,
      }),
    ).toBe(
      "yarn up c@2.1.0 && git checkout -- ':(glob).vendor/**/package.json' && yarn install && yarn alepha vendor sync",
    );
  });

  it("quotes what a repository could slip into a shell", ({ expect }) => {
    const command = codeDependencyCommand("npm", [
      dependency("x;$(id)", "^1.0.0", ["a'b $(id)/package.json"]),
    ]);
    expect(command).toBe("npm install -w 'a'\\''b $(id)' 'x;$(id)@2.1.0'");
  });
});
