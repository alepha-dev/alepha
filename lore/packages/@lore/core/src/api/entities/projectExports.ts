import { type Infer, z } from "alepha";
import { users } from "alepha/api/users";
import { $entity, db } from "alepha/orm";

import { exportFiltersSchema } from "../schemas/exportFiltersSchema.ts";
import { exportFormatSchema } from "../schemas/exportFormatSchema.ts";
import { exportKindSchema } from "../schemas/exportKindSchema.ts";
import { exportManifestSchema } from "../schemas/exportManifestSchema.ts";
import { projects } from "./projects.ts";

/**
 * One export of a project's quests, epics and folios (#E198): what was
 * asked, by whom, and where the job is with it.
 *
 * The job writes the bundle into the `project-exports` bucket, which keeps a
 * file a day; the row says `ready` and names the file. Only the member who
 * asked reads the row and downloads the file. The hourly check deletes rows
 * past `expiresAt`, whose file the bucket has dropped by then.
 *
 * A leaf: nothing references it, and it cascades from its project and its
 * requester.
 */
export const projectExports = $entity({
  name: "project_exports",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    requestedBy: db.ref(z.uuid(), () => users.cols.id, {
      onDelete: "cascade",
    }),
    kinds: z.array(exportKindSchema),
    format: exportFormatSchema.meta({ mode: "text" }),
    filters: exportFiltersSchema,
    status: z.enum(["pending", "ready", "failed"]).meta({ mode: "text" }),
    /**
     * The bundle in the `project-exports` bucket, once ready. No foreign
     * key: the bucket's own expiry deletes the file row.
     */
    fileId: z.uuid().optional(),
    manifest: exportManifestSchema.optional(),
    error: z.string().max(500).optional(),
    expiresAt: z.datetime(),
  }),
  indexes: [
    { columns: ["projectId", "requestedBy"] },
    { columns: ["expiresAt"] },
  ],
});

export type ProjectExport = Infer<typeof projectExports.schema>;
