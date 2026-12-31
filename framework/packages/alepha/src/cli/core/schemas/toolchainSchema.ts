import { type Infer, z } from "alepha";

/**
 * The tools an app is linted, formatted, type checked and tested with.
 *
 * - `node`: oxlint, oxfmt, `tsrs` and Vitest.
 * - `bun`: Bun's own linter, formatter, type checker and test runner.
 *
 * Vite and Playwright are in both, and neither says what the app runs on:
 * that is `build.runtime`.
 */
export const toolchainSchema = z.enum(["node", "bun"]);

export type Toolchain = Infer<typeof toolchainSchema>;
