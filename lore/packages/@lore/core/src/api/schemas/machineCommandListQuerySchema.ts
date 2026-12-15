import { type Infer, z } from "alepha";

/**
 * What a machine's Commands tab narrows its list by (#Q5214): kinds and
 * statuses comma-joined (`?kind=deploy,upgrade`), a closed range of
 * calendar days on when the command was asked, and words found in its
 * reason. `offset` and `limit` page through it, newest first.
 */
export const machineCommandListQuerySchema = z.object({
  limit: z.integer().min(1).max(200).optional(),
  offset: z.integer().min(0).optional(),
  kind: z.string().optional(),
  status: z.string().optional(),
  createdAt: z.dateRange().optional(),
  search: z.string().max(200).optional(),
});

export type MachineCommandListQuery = Infer<
  typeof machineCommandListQuerySchema
>;
