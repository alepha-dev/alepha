import { defineConfig } from "vitest/config";

import { workspaceProjects } from "../../scripts/vitest.projects.ts";

/**
 * This workspace's Vitest project, spread by the repo-root config.
 */
export const projects = workspaceProjects(import.meta.url, {
  name: "lore-uptime",
});

export default defineConfig({ test: { projects } });
