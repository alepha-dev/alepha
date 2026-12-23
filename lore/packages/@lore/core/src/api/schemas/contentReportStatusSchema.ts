import { type Infer, z } from "alepha";

/**
 * Where a report stands: `open` until an admin answers it, then `removed`
 * (the content is gone) or `dismissed` (it stays).
 */
export const contentReportStatusSchema = z.enum([
  "open",
  "removed",
  "dismissed",
]);

export type ContentReportStatus = Infer<typeof contentReportStatusSchema>;
