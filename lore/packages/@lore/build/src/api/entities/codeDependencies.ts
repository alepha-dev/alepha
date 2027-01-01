import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { codeDependencySchema } from "../schemas/codeDependencySchema.ts";
import { codeDependencyStateSchema } from "../schemas/codeDependencyStateSchema.ts";
import { codeVendoredSourceSchema } from "../schemas/codeVendoredSourceSchema.ts";
import { codeRepositories } from "./codeRepositories.ts";

/**
 * A repository's dependencies as the last check found them (#E270), one row
 * per repository, deleted with it.
 *
 * The counts are columns so that a page wanting only them, as every Code
 * page does for the tab, never loads `packages` nor `vendored`.
 */
export const codeDependencies = $entity({
  name: "code_dependencies",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    repositoryId: db.ref(z.integer(), () => codeRepositories.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * The default branch's commit that was read.
     */
    commitSha: z.string().length(40).optional(),
    state: codeDependencyStateSchema.meta({ mode: "text" }),
    manager: z
      .enum(["bun", "yarn", "pnpm", "npm"])
      .meta({ mode: "text" })
      .optional(),
    lockfile: z.string().optional(),
    major: db.default(z.integer(), 0),
    minor: db.default(z.integer(), 0),
    patch: db.default(z.integer(), 0),
    total: db.default(z.integer(), 0),
    packages: z.array(codeDependencySchema),
    /**
     * The source it vendors (#E277), and 1 when that is behind.
     */
    vendored: codeVendoredSourceSchema.optional(),
    vendoredBehind: db.default(z.integer(), 0),
    /**
     * When npm was last asked, which a push does not do for a package it
     * already knows.
     */
    checkedAt: z.datetime().optional(),
    /**
     * When somebody, or the night, last wanted npm asked again, and the
     * request the last check served: one is waiting while they differ.
     */
    refreshRequestedAt: z.datetime().optional(),
    refreshServedAt: z.datetime().optional(),
  }),
  indexes: [{ columns: ["repositoryId"], unique: true }],
});

export type CodeDependenciesRow = Infer<typeof codeDependencies.schema>;
