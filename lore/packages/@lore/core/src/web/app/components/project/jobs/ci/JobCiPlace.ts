import type { JobCiProvider } from "../../../../../../api/schemas/jobCiRunSchema.ts";

/**
 * Where a step is, to read its log.
 */
export interface JobCiPlace {
  projectId: number;
  ci: JobCiProvider;
  ciJobId: string;
  step: number;
  task?: number;
}
