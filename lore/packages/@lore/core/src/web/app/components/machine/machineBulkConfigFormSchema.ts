import { z } from "alepha";

import { isMemoryMax } from "../../../../machine/schemas/machineConfigSchema.ts";

/**
 * The bulk lanes and memory cap form (#Q5276): each field optional, and
 * only those filled in are set. The memory cap takes what Bay's
 * `runners:memoryMax` takes, its 64M floor included.
 */
export const machineBulkConfigFormSchema = z.object({
  write: z.integer().min(0).max(64).optional(),
  read: z.integer().min(0).max(64).optional(),
  chat: z.integer().min(0).max(64).optional(),
  memoryMax: z
    .text({ maxLength: 16 })
    .refine(
      (value) => !value.trim() || isMemoryMax(value.trim()),
      "off, 50%, 16G or 512M",
    )
    .optional(),
});
