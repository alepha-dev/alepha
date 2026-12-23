import { type Infer, z } from "alepha";

/**
 * Why a member reports something somebody wrote, in the order the dialog
 * lists them.
 */
export const contentReportReasonSchema = z.enum([
  "harassment",
  "hate",
  "sexual",
  "violence",
  "illegal",
  "spam",
  "other",
]);

export type ContentReportReason = Infer<typeof contentReportReasonSchema>;
