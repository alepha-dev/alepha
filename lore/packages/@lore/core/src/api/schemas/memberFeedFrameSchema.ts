import { type Infer, z } from "alepha";

/**
 * One frame of a member's live feed (#Q4759), either way: what the server
 * sends a member's tab, and what a tab sends back. `kind` names the package
 * that reads it (`chat`, `job.changed`, ...) and `data` is that package's
 * own frame, which it validates against its own schema: core knows none of
 * them, so any package can add a kind without core changing.
 *
 * A frame is a hint, never the record: the database is the source of truth,
 * and a tab that reconnects reads again over HTTP.
 */
export const memberFeedFrameSchema = z.object({
  kind: z.text(),
  data: z.record(z.text(), z.any()),
});

export type MemberFeedFrame = Infer<typeof memberFeedFrameSchema>;
