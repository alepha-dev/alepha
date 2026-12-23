import { type Infer, z } from "alepha";

/**
 * What can be reported: a message of any conversation (a room, a direct
 * message, a bot's), or a comment of any thread.
 */
export const contentReportKindSchema = z.enum(["chat-message", "comment"]);

export type ContentReportKind = Infer<typeof contentReportKindSchema>;
