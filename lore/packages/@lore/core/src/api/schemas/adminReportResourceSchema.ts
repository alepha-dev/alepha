import { type Infer, z } from "alepha";

import { contentReportFileSchema } from "./contentReportFileSchema.ts";
import { contentReportKindSchema } from "./contentReportKindSchema.ts";
import { contentReportReasonSchema } from "./contentReportReasonSchema.ts";
import { contentReportStatusSchema } from "./contentReportStatusSchema.ts";

const person = z.object({ id: z.uuid(), name: z.string() });

/**
 * One report as the admin shell lists it: the copy taken when it was sent,
 * never a way into the conversation it comes from.
 */
export const adminReportResourceSchema = z.object({
  id: z.uuid(),
  createdAt: z.string(),
  kind: contentReportKindSchema,
  place: z.string(),
  project: z.object({ id: z.integer(), title: z.string() }),
  reason: contentReportReasonSchema,
  note: z.string().optional(),
  status: contentReportStatusSchema,
  /**
   * Absent once the account is deleted.
   */
  reporter: person.optional(),
  /**
   * Whose words these are. Absent for a bot's answer, and for an account
   * deleted since.
   */
  reported: person.optional(),
  /**
   * The bot that wrote it, alone or on the reported person's behalf.
   */
  bot: z.string().optional(),
  content: z.string(),
  files: z.array(contentReportFileSchema.extend({ url: z.string() })),
  resolvedAt: z.string().optional(),
  resolvedBy: person.optional(),
});

export type AdminReportResource = Infer<typeof adminReportResourceSchema>;
