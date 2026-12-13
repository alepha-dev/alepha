import { type Infer, z } from "alepha";

/**
 * The `hostUnits` card's filter (#Q4425): which machine, by slug, among the
 * project's own and then those lent to it; empty is the first of them
 * (#Q5109).
 */
export const hostUnitsCardFiltersSchema = z.object({
  host: z.string().max(64).default(""),
});

export type HostUnitsCardFilters = Infer<typeof hostUnitsCardFiltersSchema>;
