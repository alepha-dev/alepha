import type { CodeBrowserController } from "@lore/build/api";
import {
  canInProject,
  currentProjectAtom,
  hasCapability,
} from "@lore/core/web";
import { useClient, useQuery, useStore } from "alepha/react";

export interface SessionCode {
  projectId: number;
  projectSlug: string;
  /**
   * Where the session's files are read, the first that has one: its branch
   * once pushed, the commit it started from, the default branch.
   */
  refs: string[];
}

export interface UseSessionCodeOptions {
  branch?: string;
  commit?: string;
  /**
   * The session touched a file: nothing is asked before.
   */
  enabled: boolean;
}

/**
 * The repository a session's files are read from, `undefined` when Lore
 * does not host it or the viewer cannot read it: the session then works as
 * it does without a repository.
 */
export const useSessionCode = (
  options: UseSessionCodeOptions,
): SessionCode | undefined => {
  const [project] = useStore(currentProjectAtom);
  const api = useClient<CodeBrowserController>();
  const readable =
    project !== undefined &&
    hasCapability(project, "build") &&
    canInProject(project, "code:read");
  const { data } = useQuery(
    {
      enabled: options.enabled && readable,
      key: ["session-code", project?.id, options.branch],
      staleTime: [1, "minute"],
      handler: () =>
        api.getGitRepository({ params: { projectId: project!.id } }),
      onError: () => {},
    },
    [options.enabled, readable, project?.id, options.branch],
  );
  if (!project || !readable || !data) return undefined;
  const { branch, commit } = options;
  return {
    projectId: project.id,
    projectSlug: project.slug,
    refs: [
      ...(branch && data.branches.some((it) => it.name === branch)
        ? [branch]
        : []),
      ...(commit ? [commit] : []),
      data.repository.defaultBranch,
    ],
  };
};
