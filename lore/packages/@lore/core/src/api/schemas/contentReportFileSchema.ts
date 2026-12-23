import { type Infer, z } from "alepha";

/**
 * A file the reported content carried, as it was when it was reported: the
 * name stays readable once the file is gone.
 */
export const contentReportFileSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  mimeType: z.string(),
  size: z.number(),
});

export type ContentReportFile = Infer<typeof contentReportFileSchema>;
