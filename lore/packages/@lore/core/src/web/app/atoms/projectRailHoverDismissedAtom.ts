import { $atom, z } from "alepha";

/**
 * The project id whose rail hover card was dismissed by clicking its icon,
 * held until the pointer leaves that button (#Q5572).
 *
 * Stored in an atom rather than a component-local ref because `ProjectRail`
 * sits inside `ProjectView` (`/:projectSlug`), and the router keys that layer
 * by its compiled path: switching projects unmounts and remounts the rail,
 * which wiped a local ref and let the card reopen under the stationary cursor.
 *
 * Wrapped in an object because `$atom` schemas must be object or array.
 */
export const projectRailHoverDismissedAtom = $atom({
  name: "lor.project.rail.hover.dismissed",
  schema: z.object({
    projectId: z.integer().optional(),
  }),
  default: {},
});
