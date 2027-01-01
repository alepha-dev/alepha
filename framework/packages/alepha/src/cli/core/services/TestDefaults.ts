import { availableParallelism } from "node:os";

import { $inject } from "alepha";
import { Runner } from "alepha/command";

/**
 * What `alepha test` sets before it reads `test` in `alepha.config.ts`, on
 * both toolchains (#Q6804). Every option the app sets wins, except `exclude`,
 * which adds up.
 */
export interface TestDefaultOptions {
  exclude: string[];
  testTimeout: number;
  maxWorkers?: number;
  retry?: number;
}

export class TestDefaults {
  /**
   * A folder whose name starts with a dot holds no spec of this checkout:
   * `.git`, or `.claude/worktrees`, where another branch is checked out.
   * Relative to the root, so a checkout under `.claude/worktrees/` keeps its
   * own specs.
   */
  protected static readonly EXCLUDE = ["**/node_modules/**", "**/.*/**"];

  /**
   * The first test of a spec pays for the start of a whole app, past Vitest's
   * 5 s once every file of a suite runs at once.
   */
  protected static readonly TIMEOUT = 20_000;

  /**
   * A machine of Lore CI runs other jobs at the same time.
   */
  protected static readonly LORE_CI_WORKERS = 4;
  protected static readonly LORE_CI_RETRY = 2;

  /**
   * Packages that import a stylesheet, which Node.js cannot load: Vite has to.
   * Nothing to do on Bun.
   */
  public static readonly INLINE = ["@alepha/ui"];

  protected readonly runner = $inject(Runner);

  public options(): TestDefaultOptions {
    return {
      exclude: [...TestDefaults.EXCLUDE],
      testTimeout: TestDefaults.TIMEOUT,
      ...(this.runner.isLoreCi() && {
        maxWorkers: Math.min(
          TestDefaults.LORE_CI_WORKERS,
          availableParallelism(),
        ),
        retry: TestDefaults.LORE_CI_RETRY,
      }),
    };
  }
}
