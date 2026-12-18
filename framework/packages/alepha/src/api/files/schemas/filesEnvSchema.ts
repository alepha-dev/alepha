import { type Infer, z } from "alepha";

export const filesEnvSchema = z.object({
  /**
   * The most all stored files may add up to, in megabytes, every storage
   * together. Seeds `filesOptions.maxTotalSize`, and wins over a value the
   * application set in code: a quota belongs to where the app is deployed.
   *
   * @example
   * FILES_MAX_TOTAL_SIZE=2048
   */
  FILES_MAX_TOTAL_SIZE: z
    .number()
    .min(0)
    .meta({ secret: false })
    .describe(
      "Most megabytes all stored files may add up to, every storage together. 0 is unlimited.",
    )
    .optional(),

  /**
   * The most one user's uploads may add up to, in megabytes. Seeds
   * `filesOptions.maxUserSize`, and wins over a value set in code.
   *
   * @example
   * FILES_MAX_USER_SIZE=512
   */
  FILES_MAX_USER_SIZE: z
    .number()
    .min(0)
    .meta({ secret: false })
    .describe(
      "Most megabytes the uploads of one user may add up to, every storage together. 0 is unlimited.",
    )
    .optional(),
});

declare module "alepha" {
  interface Env extends Partial<Infer<typeof filesEnvSchema>> {}
}
