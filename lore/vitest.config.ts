import { defineConfig } from "vitest/config";

import { projects as lore } from "./apps/lore/vitest.config.ts";
import { projects as loreUptime } from "./apps/uptime/vitest.config.ts";
import { projects as loreSdk } from "./packages/@alepha/lore/vitest.config.ts";
import { projects as loreChat } from "./packages/@lore/chat/vitest.config.ts";
import { projects as loreCore } from "./packages/@lore/core/vitest.config.ts";
import { projects as lorePlanRequirements } from "./packages/@lore/plan-requirements/vitest.config.ts";
import { projects as lorePlan } from "./packages/@lore/plan/vitest.config.ts";
import { projects as lorePrompts } from "./packages/@lore/prompts/vitest.config.ts";
import { projects as loreRemember } from "./packages/@lore/remember/vitest.config.ts";
import { projects as loreShip } from "./packages/@lore/ship/vitest.config.ts";
import { workspaceProjects } from "./scripts/vitest.projects.ts";

/**
 * The suite, as one project per workspace. Each workspace owns a
 * `vitest.config.ts` naming itself through `workspaceProjects`; this file is
 * the import list that makes a root `yarn test` the union of them.
 *
 * `apps/e2e` is out of it on purpose: it drives built artefacts and a Go
 * toolchain, and runs through `yarn e2e` and `yarn e2e-cli`. The vendored framework is out of
 * it too: its suite runs where it is developed, in `alepha-dev/alepha`.
 */
export default defineConfig({
  test: {
    projects: [
      ...workspaceProjects(import.meta.url, {
        name: "lore-monorepo",
        include: ["*.spec.ts", "scripts/**/*.spec.ts"],
      }),
      ...lore,
      ...loreSdk,
      ...loreCore,
      ...lorePlan,
      ...lorePlanRequirements,
      ...loreRemember,
      ...loreChat,
      ...lorePrompts,
      ...loreShip,
      ...loreUptime,
    ],
  },
});
