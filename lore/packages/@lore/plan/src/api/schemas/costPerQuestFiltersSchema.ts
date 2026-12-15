import { type Infer, z } from "alepha";

/**
 * The `costPerQuest` dashboard metric's filters (#Q5138): none, the board's
 * window is the only knob.
 */
export const costPerQuestFiltersSchema = z.object({});

export type CostPerQuestFilters = Infer<typeof costPerQuestFiltersSchema>;
