import { type Infer, z } from "alepha";

/**
 * One verification step of a build report (#Q6817), as
 * `alepha verify --report` writes it. `phase` is a plain string here: a later
 * CLI may name one this Lore does not know.
 */
export const buildReportStepSchema = z.object({
  name: z.string().min(1).max(200),
  phase: z.string().min(1).max(32).optional(),
  durationMs: z.integer().min(0),
});

export type BuildReportStep = Infer<typeof buildReportStepSchema>;
