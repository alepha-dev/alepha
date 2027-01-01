import { type Infer, z } from "alepha";

/**
 * The tools an app is linted, formatted, type checked, tested, built and served
 * in development with.
 *
 * - `node`: oxlint, oxfmt, `tsrs`, Vitest and Vite.
 * - `bun`: Bun's own linter, formatter, type checker, test runner and bundler.
 *
 * Playwright is in both, and neither says what the app runs on: that is
 * `build.runtime`.
 */
export const toolchainSchema = z.enum(["node", "bun"]);

export type Toolchain = Infer<typeof toolchainSchema>;
