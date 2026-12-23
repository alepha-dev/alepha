import { type Infer, z } from "alepha";

import { contentReportKindSchema } from "./contentReportKindSchema.ts";
import { contentReportReasonSchema } from "./contentReportReasonSchema.ts";

/**
 * What a member sends to report something. The project is never asked: the
 * content names its own.
 */
export const contentReportBodySchema = z.object({
  kind: contentReportKindSchema,
  /**
   * The message's id, or the comment's.
   */
  id: z.string().min(1).max(64),
  reason: contentReportReasonSchema,
  note: z.string().trim().max(1000).optional(),
});

export type ContentReportBody = Infer<typeof contentReportBodySchema>;
