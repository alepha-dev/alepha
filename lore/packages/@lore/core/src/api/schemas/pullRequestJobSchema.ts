import { type Infer, z } from "alepha";

import { HOST_JOB_STATUSES } from "./hostJobValues.ts";

export const pullRequestJobSchema = z.object({
  id: z.uuid(),
  status: z.enum(HOST_JOB_STATUSES),
  prompt: z.string().optional(),
  turns: z.integer().optional(),
  inputTokens: z.integer().optional(),
  outputTokens: z.integer().optional(),
  costUsd: z.number().optional(),
  queuedAt: z.string(),
  startedAt: z.string().optional(),
  endedAt: z.string().optional(),
  sessionRoomId: z.string().optional(),
});

export type PullRequestJob = Infer<typeof pullRequestJobSchema>;
