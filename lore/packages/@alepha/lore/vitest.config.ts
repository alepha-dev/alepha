import { defineConfig } from "vitest/config";

import { workspaceProjects } from "../../../../framework/scripts/vitest.projects.ts";

/**
 * This workspace's Vitest projects.
 *
 * `projects` is spread by the repo-root `vitest.config.ts`; the default export
 * is what a standalone `vitest run` in this directory loads. Both read the
 * same array, so `yarn test` and `yarn w @alepha/lore test` collect the same files.
 */
export const projects = workspaceProjects(import.meta.url, {
  name: "@alepha/lore",
  // The three variables an agent job runs with are cleared: a spec that does
  // not name them would otherwise read the job's own, and could reach the real
  // instance with its key (#Q5997).
  env: {
    DATABASE_URL: ":memory:",
    LORE_URL: "",
    LORE_API_KEY: "",
    LORE_JOB_KEY: "",
  },
  jsdom: true,
});

export default defineConfig({ test: { projects } });
