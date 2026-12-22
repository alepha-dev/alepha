import { type Infer, z } from "alepha";

/**
 * Event triggers declared on a DB-backed Lore CI pipeline (#E231, #Q5506).
 *
 * `pull_request` lets a job run the pipeline on its own branch with `ci_run`.
 * It takes no filter (#Q6033): the `branches` and `paths` a pipeline stored
 * before are dropped when it is read.
 */
export const ciPipelineTriggersSchema = z.object({
  pull_request: z.object({}).optional(),
  push: z
    .object({
      branches: z.array(z.string().min(1).max(200)).max(50).optional(),
      paths: z.array(z.string().min(1).max(256)).max(100).optional(),
    })
    .optional(),
  tag: z
    .object({
      tags: z.array(z.string().min(1).max(200)).max(50).optional(),
    })
    .optional(),
  dispatch: z
    .object({
      inputs: z
        .record(
          z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/),
          z.object({
            type: z.enum(["string", "boolean", "choice"]),
            required: z.boolean().optional(),
            default: z.union([z.string().max(500), z.boolean()]).optional(),
            description: z.string().max(300).optional(),
            options: z.array(z.string().min(1).max(120)).max(50).optional(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export type CiPipelineTriggers = Infer<typeof ciPipelineTriggersSchema>;
