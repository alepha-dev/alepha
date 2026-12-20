import { projectParamsSchema } from "@lore/core/schemas";
import { z } from "alepha";

import { CODE_COMMIT_STATUS_STATES } from "../../api/schemas/codeCommitStatusStateSchema.ts";

/**
 * `code_status_set`'s params (#Q5444, kept by #Q5778).
 */
export const codeStatusSetParamsSchema = projectParamsSchema
  .extend({
    sha: z
      .string()
      .min(40)
      .max(40)
      .describe("Full 40-character commit sha to record the status on."),
    context: z
      .string()
      .min(1)
      .max(200)
      .describe("Status check context name (e.g. ci/verify)."),
    state: z
      .enum(CODE_COMMIT_STATUS_STATES)
      .describe("Status state: pending, passing, or failing."),
    description: z
      .string()
      .max(500)
      .describe("Short human-readable summary.")
      .optional(),
    targetUrl: z
      .string()
      .max(1000)
      .describe("Optional http(s) URL linking to build logs.")
      .optional(),
  })
  .strict();
