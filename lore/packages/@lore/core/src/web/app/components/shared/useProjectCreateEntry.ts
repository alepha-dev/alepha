import { useStore } from "alepha/react";
import { useAuth } from "alepha/react/auth";

import { userProjectsAtom } from "../../atoms/userProjectsAtom.ts";

export interface ProjectCreateEntry {
  /**
   * `shown`: the entry works. `limit`: shown disabled, with the limit
   * message, since the reader owns `maxProjects` projects already.
   * `hidden`: the reader may not create a project at all (a guest).
   */
  state: "shown" | "limit" | "hidden";
  /**
   * The limit, for the `limit` message.
   */
  maxProjects?: number;
}

/**
 * What every "Create project" entry shows (#Q4776): Home, its header, the
 * project switcher, the rail, My projects and the create page itself.
 *
 * Hidden for a reader who lacks `project:create`, a guest (#Q4775). That is
 * read from the permissions the session carries, known on the first paint,
 * so the entry never flashes to a guest while the overview loads; the
 * overview's `createRefusal` says the same once it is there. The limit
 * comes from the overview only: until it loads, the entry is shown, as
 * before.
 *
 * A signed-out visitor is answered `shown`: Home's hero turns the entry into
 * a sign-up or a sign-in.
 */
export const useProjectCreateEntry = (): ProjectCreateEntry => {
  const auth = useAuth();
  const [overview] = useStore(userProjectsAtom);
  const maxProjects = overview?.maxProjects;

  if (
    auth.user &&
    (!auth.has("project:create") || overview?.createRefusal === "permission")
  ) {
    return { state: "hidden", maxProjects };
  }
  if (overview && !overview.canCreate) return { state: "limit", maxProjects };
  return { state: "shown", maxProjects };
};
