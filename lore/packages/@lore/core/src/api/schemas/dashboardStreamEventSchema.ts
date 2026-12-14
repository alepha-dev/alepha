import { type Infer, z } from "alepha";

import { dashboardCardResourceSchema } from "./dashboardCardResourceSchema.ts";
import { dashboardCardValueSchema } from "./dashboardCardValueSchema.ts";

/**
 * One event of a project board's value stream (#Q5144), by `type`:
 *
 * - `values`: some cards' values, as their metric group settled (a stored
 *   board, or a dashboard that is not the first);
 * - `slots`: the computed board's slots, in reading order, before any of
 *   them is decided;
 * - `decisions`: computed slots that became final, each with its tile and
 *   value, or with neither when the slot is dropped;
 * - `done`: the last event, carrying when the numbers were read.
 *
 * One flat object rather than a union: every field but `type` is optional,
 * and the page reads the one its `type` names.
 */
export const dashboardStreamEventSchema = z.object({
  type: z.enum(["values", "slots", "decisions", "done"]),
  values: z.array(dashboardCardValueSchema).optional(),
  slots: z.array(z.string()).optional(),
  decisions: z
    .array(
      z.object({
        slot: z.string(),
        card: dashboardCardResourceSchema.optional(),
        value: dashboardCardValueSchema.optional(),
      }),
    )
    .optional(),
  refreshedAt: z.string().optional(),
});

export type DashboardStreamEvent = Infer<typeof dashboardStreamEventSchema>;
