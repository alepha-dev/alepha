import type { RequirementFilter } from "../../../../api/schemas/requirementFilterSchema.ts";

/**
 * The Requirements table's filter values, as its filter form holds them.
 */
export interface RequirementFilterValues {
  search?: string;
  status?: string[];
  type?: string[];
  priority?: string[];
  verifiedBy?: "usecases" | "metric" | "none";
  release?: string;
}

/**
 * The same as the server reads them (#E264): an emptied field is no filter,
 * so two forms that filter alike share one cached answer.
 */
export const toRequirementFilter = (
  values: RequirementFilterValues,
  groupBy: RequirementFilter["groupBy"],
): RequirementFilter => {
  const list = <T extends string>(value: string[] | undefined) =>
    value?.length ? (value as T[]) : undefined;
  return {
    groupBy,
    search: values.search?.trim() || undefined,
    status: list(values.status),
    type: list(values.type),
    priority: list(values.priority),
    verifiedBy: values.verifiedBy || undefined,
    releaseId: values.release ? Number(values.release) : undefined,
  };
};
