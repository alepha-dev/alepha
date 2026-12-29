import type { RequirementPriority } from "./schemas/requirementPrioritySchema.ts";
import type { RequirementStatus } from "./schemas/requirementStatusSchema.ts";
import type { RequirementType } from "./schemas/requirementTypeSchema.ts";

/**
 * The orders the Requirements page reads its enums in (#E264). Pure, so the
 * server sorts and groups the way the page's counters and filters list them.
 */
export const REQUIREMENT_TYPES = [
  "functional",
  "non_functional",
  "constraint",
] as const satisfies readonly RequirementType[];

export const REQUIREMENT_PRIORITIES = [
  "must",
  "should",
  "could",
  "wont",
] as const satisfies readonly RequirementPriority[];

export const REQUIREMENT_STATUSES = [
  "verified",
  "failing",
  "in_development",
  "covered",
  "not_covered",
  "no_data",
] as const satisfies readonly RequirementStatus[];

/**
 * What several requirements read as at a glance: the first of these one of
 * them has.
 */
const WORST_FIRST = [
  "failing",
  "in_development",
  "not_covered",
  "no_data",
  "covered",
  "verified",
] as const satisfies readonly RequirementStatus[];

/**
 * The worst status with a count, `verified` when every count is zero.
 */
export const worstRequirementStatus = (
  counts: Record<RequirementStatus, number>,
): RequirementStatus =>
  WORST_FIRST.find((status) => counts[status] > 0) ?? "verified";
