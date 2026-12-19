import { type Infer, z } from "alepha";

import {
  PULL_REQUEST_CHECKS,
  PULL_REQUEST_REVIEWS,
  PULL_REQUEST_STATES,
} from "../entities/pullRequests.ts";
import { codeProviderSchema } from "./codeProviderSchema.ts";

/**
 * Compact pull request reference shape returned for `[[#PR42]]` resolution,
 * the `[[` picker, and hover preview cards (#Q5696).
 */
export const pullRequestRefSchema = z.object({
  number: z.integer(),
  title: z.string(),
  state: z.enum(PULL_REQUEST_STATES),
  checks: z.enum(PULL_REQUEST_CHECKS),
  review: z.enum(PULL_REQUEST_REVIEWS),
  headRef: z.string(),
  baseRef: z.string(),
  authorLogin: z.string().optional(),
  codeProvider: codeProviderSchema,
  url: z.string(),
});

export type PullRequestRef = Infer<typeof pullRequestRefSchema>;
