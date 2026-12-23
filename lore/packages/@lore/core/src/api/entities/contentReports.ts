import { type Infer, z } from "alepha";
import { $entity, db } from "alepha/orm";

import { contentReportFileSchema } from "../schemas/contentReportFileSchema.ts";
import { contentReportKindSchema } from "../schemas/contentReportKindSchema.ts";
import { contentReportReasonSchema } from "../schemas/contentReportReasonSchema.ts";
import { contentReportStatusSchema } from "../schemas/contentReportStatusSchema.ts";
import { projects } from "./projects.ts";
import { users } from "./users.ts";

/**
 * Something a member reported to the instance's admins (#Q6165): a message,
 * a direct message, a comment or a bot's answer.
 *
 * - **It holds a copy**, taken when the report is sent. The author may edit
 *   or delete the original since, and an admin is no member of the project,
 *   let alone of a private room: the copy is all they ever read of it.
 * - **The people are kept apart from the copy**, and set null with their
 *   accounts.
 * - One content may have several reports, one per person who sent one.
 */
export const contentReports = $entity({
  name: "content_reports",
  schema: z.object({
    id: db.primaryKey(z.uuid()),
    createdAt: db.createdAt(),
    updatedAt: db.updatedAt(),
    projectId: db.ref(z.integer(), () => projects.cols.id, {
      onDelete: "cascade",
    }),
    kind: contentReportKindSchema.meta({ mode: "text" }),
    /**
     * The message's id or the comment's, as text. Not a foreign key: it names
     * a row of one of several tables, and outlives it.
     */
    targetId: z.string().min(1).max(64),
    /**
     * Where it was written, in words: "Direct message", "Quest comment".
     */
    place: z.string().max(100),
    reporterId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    reportedUserId: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
    /**
     * The bot that wrote it, by the name it had.
     */
    bot: z.string().max(100).optional(),
    reason: contentReportReasonSchema.meta({ mode: "text" }),
    note: z.string().max(1000).optional(),
    content: z.string().meta({ size: "rich" }),
    files: z.array(contentReportFileSchema).optional(),
    status: contentReportStatusSchema.meta({ mode: "text" }),
    resolvedAt: z.datetime().optional(),
    resolvedBy: db.ref(z.uuid().optional(), () => users.cols.id, {
      onDelete: "set null",
    }),
  }),
  indexes: [
    // The admin's list, newest first.
    { columns: ["status", "createdAt"] },
    // Every report of one content: a repeat, and what a removal settles.
    { columns: ["kind", "targetId"] },
    { columns: ["projectId"] },
  ],
});

export type ContentReport = Infer<typeof contentReports.schema>;
