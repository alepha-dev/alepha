import { type Infer, z } from "alepha";

/**
 * How many of each coverage gap (#E264). `getRequirementCoverage` lists them.
 */
export const requirementGapCountsSchema = z.object({
  requirementsNotVerified: z.integer(),
  useCasesWithoutRequirement: z.integer(),
  personasWithoutPassingUseCase: z.integer(),
  personasWithUnknownRole: z.integer(),
  epicsWithoutUseCase: z.integer(),
});

export type RequirementGapCounts = Infer<typeof requirementGapCountsSchema>;
