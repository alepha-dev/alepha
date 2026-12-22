import { type Infer, z } from "alepha";

import { ciPipelineSlugSchema } from "../../../../../../api/schemas/ciPipelineSlugSchema.ts";
import { ciSecretNameSchema } from "../../../../../../api/schemas/ciSecretNameSchema.ts";

/**
 * A pipeline as its editor page holds it (#Q6129): the API's records keyed by
 * name (jobs, services) are lists, so a name can be typed and a row moved, and
 * environment variables are `NAME=value` lines. `ciPipelineForm.ts` converts
 * both ways.
 */
export const ciPipelineFormSchema = z.object({
  name: z.string().min(1).max(120),
  slug: ciPipelineSlugSchema,
  enabled: z.boolean(),
  pullRequest: z.boolean(),
  push: z.boolean(),
  pushBranches: z.array(z.string().min(1).max(200)).max(50),
  pushPaths: z.array(z.string().min(1).max(256)).max(100),
  tag: z.boolean(),
  tagPatterns: z.array(z.string().min(1).max(200)).max(50),
  dispatch: z.boolean(),
  jobs: z
    .array(
      z.object({
        key: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/),
        name: z.string().max(120).optional(),
        needs: z.array(z.string().min(1).max(64)).max(20).optional(),
        timeoutMinutes: z.integer().min(1).max(720).optional(),
        secrets: z.array(ciSecretNameSchema).max(50).optional(),
        cache: z.array(z.string().min(1).max(256)).max(20).optional(),
        steps: z
          .array(
            z.object({
              name: z.string().min(1).max(200),
              workingDirectory: z.string().max(256).optional(),
              run: z.string().min(1).max(65_536),
              timeoutMinutes: z.integer().min(1).max(720).optional(),
              env: z.string().optional(),
            }),
          )
          .min(1)
          .max(30)
          .default([{ name: "Run", run: "" }]),
        services: z
          .array(
            z.object({
              name: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
              image: z.string().min(1).max(255),
              ports: z
                .array(
                  // 1 to 65535, as text: what is typed into a list of tags.
                  z
                    .string()
                    .regex(
                      /^([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5])$/,
                    ),
                )
                .min(1)
                .max(16),
              env: z.string().optional(),
            }),
          )
          .max(8)
          .optional(),
        env: z.string().optional(),
      }),
    )
    .min(1)
    .max(20),
});

export type CiPipelineForm = Infer<typeof ciPipelineFormSchema>;
