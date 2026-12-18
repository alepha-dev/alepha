import { type Infer, z } from "alepha";

export const epicRequirementCoverageSchema = z.object({
  useCases: z.array(
    z.object({
      number: z.integer(),
      title: z.string(),
      status: z.string(),
    }),
  ),
  requirements: z.array(
    z.object({
      number: z.integer(),
      statement: z.string(),
      status: z.string(),
      priority: z.string(),
    }),
  ),
});

export type EpicRequirementCoverage = Infer<
  typeof epicRequirementCoverageSchema
>;
