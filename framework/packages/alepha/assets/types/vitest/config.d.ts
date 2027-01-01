import type { Plugin } from "vite";

export type { Plugin };

/**
 * The options `alepha test` applies on both toolchains.
 */
interface SharedTestOptions {
  /**
   * The spec files to run, as globs.
   */
  include?: string[];
  /**
   * The files to leave out, as globs, beside `node_modules` and dot-folders.
   */
  exclude?: string[];
  /**
   * `node`, the default, or `jsdom`.
   */
  environment?: "node" | "jsdom";
  /**
   * Files run before each spec file.
   */
  setupFiles?: string | string[];
  /**
   * Environment variables of the specs.
   */
  env?: Partial<Record<string, string>>;
  /**
   * How long a test may take, in milliseconds. 20 s by default.
   */
  testTimeout?: number;
  /**
   * How many times a failing test runs again. A test may set its own. None by
   * default, 2 in Lore CI.
   */
  retry?: number;
  /**
   * How many processes run the spec files. One per core by default, 4 at most in
   * Lore CI.
   */
  maxWorkers?: number;
  /**
   * Accepted for toolchain "node", where a package that Node.js cannot load as
   * it is has to be named. Bun loads it: nothing to do.
   */
  server?: { deps?: { inline?: true | (string | RegExp)[] } };
}

/**
 * `test` in `alepha.config.ts`, for `toolchain: "bun"`: the options of Vitest
 * that `alepha test` applies to `bun test`, and no other.
 */
export interface TestUserConfig extends SharedTestOptions {
  /**
   * Whether `describe`, `it`, `expect` and the hooks are globals. On by default.
   */
  globals?: boolean;
  clearMocks?: boolean;
  mockReset?: boolean;
  restoreMocks?: boolean;
  unstubEnvs?: boolean;
  unstubGlobals?: boolean;
  /**
   * Groups of specs, each with its environment.
   */
  projects?: TestProjectInlineConfiguration[];
}

/**
 * An entry of `test.projects`.
 */
export interface TestProjectInlineConfiguration {
  extends?: true;
  /**
   * The plugins of `jsdomProject`, and no other.
   */
  plugins?: Plugin[];
  resolve?: {
    conditions?: string[];
    mainFields?: string[];
  };
  test?: SharedTestOptions & {
    name?: string | { label: string; color?: string };
    execArgv?: string[];
  };
}
