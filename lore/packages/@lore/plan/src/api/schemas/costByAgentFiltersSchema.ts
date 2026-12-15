import { type Infer, z } from "alepha";

/**
 * The `costByAgent` dashboard metric's filters (#Q5138): none, the board's
 * window is the only knob.
 */
export const costByAgentFiltersSchema = z.object({});

export type CostByAgentFilters = Infer<typeof costByAgentFiltersSchema>;
