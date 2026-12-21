import type { Infer } from "alepha";

import { botSignatureSchema } from "./botSignatureSchema.ts";
import { commentSourceSchema } from "./commentSourceSchema.ts";

/**
 * A comment's `source` as core stores it: what the writer said of itself
 * (`commentSourceSchema`, the shape every route accepts and answers), and the
 * bot that wrote it (#E251), which only `CommentService` sets.
 *
 * ⚠️ Never a body schema and never a response one: a body could forge the
 * signature, and a response would hand its job id to a reader who may not
 * open the job. A route answers `CommentService.withBots`.
 */
export const storedCommentSourceSchema = commentSourceSchema.extend({
  bot: botSignatureSchema.optional(),
});

export type StoredCommentSource = Infer<typeof storedCommentSourceSchema>;
