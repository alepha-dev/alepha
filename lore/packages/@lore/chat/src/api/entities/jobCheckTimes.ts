import { projects } from "@lore/core/schemas";
import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

/**
 * How long one check of a project usually takes in its agent jobs (#E265,
 * #Q6543): one row per command and folder, its time and each step's averaged
 * over its last runs that passed. A job's Verify card says what is left from
 * it, and names the steps a command does not announce itself.
 */
export const jobCheckTimes = $entity({
  name: "job_check_times",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    /**
     * Inside the repository, empty at its root.
     */
    folder: z.text({ maxLength: 500 }),
    command: z.text({ maxLength: 300 }),
    /**
     * How many runs the times come from.
     */
    runs: z.integer().min(1),
    ms: z.integer().min(0),
    /**
     * In the order the last run went through them.
     */
    steps: z
      .array(
        z.object({
          name: z.text({ maxLength: 120 }),
          ms: z.integer().min(0),
        }),
      )
      .max(60),
  }),
  indexes: [{ columns: ["projectId", "folder", "command"], unique: true }],
});

export type JobCheckTimes = Infer<typeof jobCheckTimes.schema>;
