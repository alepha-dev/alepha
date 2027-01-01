import { type Infer, z } from "alepha";

import { ciSecretNameSchema } from "./ciSecretNameSchema.ts";

/**
 * One job node in a Lore CI pipeline's DAG (#E231, #Q5506).
 */
export const ciPipelineJobSchema = z.object({
  name: z.string().min(1).max(120).optional(),
  needs: z.array(z.string().min(1).max(64)).max(20).optional(),
  steps: z
    .array(
      z.object({
        name: z.string().min(1).max(200),
        run: z.string().min(1).max(65_536),
        workingDirectory: z.string().min(1).max(256).optional(),
        env: z.record(z.string(), z.string().max(8192)).optional(),
        timeoutMinutes: z.integer().min(1).max(720).optional(),
      }),
    )
    .min(1)
    .max(30),
  env: z.record(z.string(), z.string().max(8192)).optional(),
  secrets: z.array(ciSecretNameSchema).max(50).optional(),
  cache: z.array(z.string().min(1).max(256)).max(20).optional(),
  services: z
    .record(
      z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
      z.object({
        image: z.string().min(1).max(255),
        ports: z.array(z.integer().min(1).max(65535)).min(1).max(16),
        env: z.record(z.string(), z.string().max(8192)).optional(),
      }),
    )
    .optional(),
  timeoutMinutes: z.integer().min(1).max(720).optional(),
  /**
   * The slug of the only machine it may run on: it waits for that one
   * (#Q6725).
   */
  machine: z.string().min(1).max(64).optional(),
  /**
   * Its steps use Docker: it only goes to a machine whose jobs can (#Q6725).
   */
  docker: z.boolean().optional(),
  /**
   * It takes every write slot of its `machine`, which it must name: it waits
   * for the write jobs there to end, and none starts until it ends (#Q6816).
   */
  exclusive: z.boolean().optional(),
});

export type CiPipelineJob = Infer<typeof ciPipelineJobSchema>;
