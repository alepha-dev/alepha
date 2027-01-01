import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { buildReportAppSchema } from "../schemas/buildReportAppSchema.ts";
import { buildReportStepSchema } from "../schemas/buildReportStepSchema.ts";
import { projects } from "./projects.ts";

/**
 * What a complete verification measured (#Q6817): how long its steps took and
 * how big its builds are. One row per project, branch and UTC day, the last
 * push of the day winning, as `quality_runs` does and for its reasons; a table
 * of its own, since a quality run cannot lack its coverage.
 *
 * `steps` and `apps` are JSON: a reader always takes a report whole, and both
 * lists differ from a project to the next.
 *
 * `updatedAt` is when the kept report was pushed; `createdAt`, the day's first.
 */
export const buildReports = $entity({
  name: "build_reports",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * `YYYY-MM-DD`, stamped by the server.
     */
    day: z.string().min(10).max(10),
    commitSha: z.string().min(7).max(40),
    branch: z.string().min(1).max(200),
    /**
     * What ran it. Durations of two machines do not compare.
     */
    machine: z.string().min(1).max(200).optional(),
    durationMs: z.integer().min(0),
    steps: z.array(buildReportStepSchema),
    apps: z.array(buildReportAppSchema),
  }),
  indexes: [
    // The upsert's target, and one branch's history.
    { columns: ["projectId", "branch", "day"], unique: true },
    // The prune, oldest day first.
    { columns: ["projectId", "day"] },
  ],
});

export type BuildReport = Infer<typeof buildReports.schema>;
