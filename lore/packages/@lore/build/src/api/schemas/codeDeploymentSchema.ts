import { type Infer, z } from "alepha";

/**
 * A deployed copy of one of the project's apps and the commit it runs
 * (#E257), as Ship answers it through core's `CodeContextRegistry`.
 */
export const codeDeploymentSchema = z.object({
  app: z.text({ maxLength: 100 }),
  env: z.text({ maxLength: 100 }),
  url: z.text({ maxLength: 2048 }).optional(),
  commitSha: z.text({ maxLength: 40 }),
  dirty: z.boolean(),
  at: z.string(),
});

export type CodeDeployment = Infer<typeof codeDeploymentSchema>;
