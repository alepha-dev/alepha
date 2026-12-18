import { useClient, useQuery, useStore } from "alepha/react";

import type { ProjectController } from "../../../../api/controllers/ProjectController.ts";
import { currentProjectAtom } from "../../atoms/currentProjectAtom.ts";

/**
 * A project's members, for resolving the user ids that quest rows carry.
 *
 * `history[].by`, `createdBy`, `completedBy`, `acceptedBy` and a comment's
 * `authorId` are all bare uuids, and every surface that shows one needs the
 * same name and avatar. One hook, and one request between every consumer
 * mounted at once: the query is keyed `["project-users", projectId]`, which
 * is also what a write that changes the members invalidates.
 *
 * Failures read as `[]`, and quietly: a name is chrome, and a transient
 * failure must cost the avatar, not the feed it sits in. The `onError` marks
 * it handled, so the root `ActionErrorToaster` skips it and error reporting
 * still sees it.
 */
export const useProjectUsers = (
  enabled = true,
  _options: { assignable?: boolean } = {},
): ProjectUser[] => {
  const projectApi = useClient<ProjectController>();
  const [project] = useStore(currentProjectAtom);
  const projectId = project?.id;

  // One shared key and request for every consumer on the page (#Q4966):
  // both plain member readers and assignee pickers share `["project-users", projectId]`
  // with `assignable: true` and `ranks: true`, so `getProjectUsers` never fires twice.
  const { data } = useQuery(
    {
      key: ["project-users", projectId],
      staleTime: [2, "minutes"],
      enabled: enabled && !!projectId,
      handler: () =>
        projectApi.getProjectUsers({
          params: { id: projectId as number },
          query: { assignable: true, ranks: true },
        }),
      onError: () => {},
    },
    [projectApi, projectId],
  );

  return data ?? [];
};

export interface ProjectUser {
  id: string;
  picture?: string;
  username?: string | null;
  firstName?: string | null;
  lastName?: string | null;
  email?: string | null;
  /**
   * Whether a quest can be handed to them (their rank grants
   * `quest:update`). Absent on a stub, which reads as assignable.
   */
  assignable?: boolean;
  /**
   * The name of their rank in the project (#Q3829).
   */
  rank?: string;
  /**
   * When the member joined the project (#Q5615).
   */
  joinedAt?: string;
}
