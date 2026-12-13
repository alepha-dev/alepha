import { defineConfig } from "vitest/config";

/**
 * The end-to-end suites that drive built artefacts: the packed `lore` binary,
 * and the real Bay against a real Lore. Out of the root `yarn test` on
 * purpose, and run through `yarn e2e-cli` after `yarn build`. Only `cli/`:
 * `web/` is the Playwright suite, run by `yarn e2e`.
 */
export default defineConfig({
  test: {
    globals: true,
    include: ["cli/**/*.spec.ts"],
    // The installed Bay's suite runs in its own job (`yarn e2e-machine`,
    // `gate (bay)`): it needs Linux, Docker and a network for Bun's release.
    exclude: process.env.E2E_MACHINE ? [] : ["cli/machine.e2e.spec.ts"],
    testTimeout: 600_000, // 10 minutes
  },
});
