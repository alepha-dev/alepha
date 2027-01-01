import { type Infer, z } from "alepha";

import { codeDependencySchema } from "./codeDependencySchema.ts";
import { codeDependencyStateSchema } from "./codeDependencyStateSchema.ts";
import { codeVendoredSourceSchema } from "./codeVendoredSourceSchema.ts";

/**
 * The Dependencies tab (#E270): the default branch's packages as the last
 * check found them.
 */
export const codeDependenciesSchema = z.object({
  state: codeDependencyStateSchema,
  /**
   * A check is on its way: what is here is about to change.
   */
  checking: z.boolean(),
  /**
   * The package manager and its lockfile.
   */
  manager: z.enum(["bun", "yarn", "pnpm", "npm"]).optional(),
  lockfile: z.string().optional(),
  /**
   * The commit that was read.
   */
  commitSha: z.string().optional(),
  /**
   * When npm was last asked.
   */
  checkedAt: z.datetime().optional(),
  packages: z.array(codeDependencySchema),
  /**
   * The source it vendors, which is there even when its lockfile could not be
   * read.
   */
  vendored: codeVendoredSourceSchema.optional(),
});

export type CodeDependencies = Infer<typeof codeDependenciesSchema>;
