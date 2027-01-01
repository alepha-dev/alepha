import { type Infer, z } from "alepha";

/**
 * The sizes of one build of one app, in bytes. A figure the build does not
 * have is absent, never 0.
 */
export const buildReportAppSchema = z.object({
  app: z.string().min(1).max(200),
  /**
   * The step that built it, on a build that is not the app's main one.
   */
  build: z.string().min(1).max(200).optional(),
  clientJs: z.integer().min(0).optional(),
  clientCss: z.integer().min(0).optional(),
  clientChunks: z.integer().min(0).optional(),
  server: z.integer().min(0).optional(),
  packed: z.integer().min(0).optional(),
  dependencies: z.integer().min(0).optional(),
});

export type BuildReportApp = Infer<typeof buildReportAppSchema>;
