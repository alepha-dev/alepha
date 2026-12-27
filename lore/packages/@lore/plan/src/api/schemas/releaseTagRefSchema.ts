import type { Infer } from "alepha";

import { releases } from "../entities/releases.ts";

/**
 * A release as its tag resolves to: its id, and whether it is a draft.
 */
export const releaseTagRefSchema = releases.schema.pick({
  id: true,
  number: true,
  tag: true,
  draftAt: true,
});

export type ReleaseTagRef = Infer<typeof releaseTagRefSchema>;
