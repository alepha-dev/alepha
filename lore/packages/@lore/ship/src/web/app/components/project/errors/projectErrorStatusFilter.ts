import type { ProjectErrorResource } from "../../../../../api/schemas/projectErrorResourceSchema.ts";

/**
 * What the inbox's Status filter can pick.
 */
export type ProjectErrorStatusChoice = "open" | "resolved";

const CHOICES: ReadonlySet<string> = new Set(["open", "resolved"]);

/**
 * Whether an error is one the Status filter asked for: any of the choices
 * picked, and every error when none is. A forwarded error matches no choice,
 * so it shows only with the filter cleared.
 *
 * ⚠️ Filters persist in the browser, and `reconcilePersistedFilters`
 * reshapes containers rather than values, so a choice the filter no longer
 * offers still arrives here: `seenAgain`, gone when a resolved error its app
 * reports again started to reopen (#Q5198). It is dropped, never matched:
 * kept, it would empty the table under a filter nobody can see.
 */
export const matchesProjectErrorStatus = (
  error: Pick<ProjectErrorResource, "status">,
  choices: readonly string[],
): boolean => {
  const known = choices.filter((choice) => CHOICES.has(choice));
  if (known.length === 0) return true;
  return known.includes(error.status);
};
