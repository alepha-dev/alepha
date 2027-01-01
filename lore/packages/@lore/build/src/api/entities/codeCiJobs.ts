import { machineJobCiStepSchema } from "@lore/core/machine";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { CI_JOB_STATUSES } from "../schemas/ciRunValues.ts";
import { codeCiRuns } from "./codeCiRuns.ts";

/**
 * One DAG job node inside a Lore CI run (`code_ci_runs`, #E231, #Q5507).
 * Remains `queued` with `machineId: null` / `hostJobId: null` until the
 * scheduler claims a free `write` slot on an online project machine (or
 * inherits the parent job's slot for child `ci_run` runs).
 */
export const codeCiJobs = $entity({
  name: "code_ci_jobs",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    runId: db.ref(z.uuid(), () => codeCiRuns.cols.id, {
      onDelete: "cascade",
    }),
    jobKey: z.string().min(1).max(64),
    name: z.string().min(1).max(120),
    needs: z.array(z.string()).optional(),
    status: db.default(
      z.enum(CI_JOB_STATUSES).meta({ mode: "text" }),
      "queued",
    ),
    machineId: z.uuid().optional(),
    hostJobId: z.uuid().optional(),
    startedAt: z.string().optional(),
    endedAt: z.string().optional(),
    exitCode: z.integer().optional(),
    stepsSummary: z.array(machineJobCiStepSchema).optional(),
    /**
     * It asks for every write slot of its machine (#Q6816), from the run's
     * snapshot.
     */
    exclusive: z.boolean().optional(),
    /**
     * How long an exclusive job has waited for ordinary write jobs to end:
     * what it waited before, and since when it waits again. Kept here so a
     * restart of Lore does not start it over.
     */
    waitedMs: z.integer().optional(),
    waitingSince: z.string().optional(),
    /**
     * Why Lore ended it itself, before any machine ran it.
     */
    reason: z.string().max(500).optional(),
  }),
  indexes: [
    { columns: ["runId", "jobKey"], unique: true },
    { columns: ["status"] },
    { columns: ["hostJobId"] },
  ],
});

export type CodeCiJobRow = Infer<typeof codeCiJobs.schema>;
