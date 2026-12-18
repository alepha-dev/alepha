import { useIsMobile } from "@alepha/ui";
import { useClient, useInject, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import type { ProjectStatusBarController } from "../../../../../api/controllers/ProjectStatusBarController.ts";
import { HOST_JOB_CHANGED } from "../../../../../api/schemas/hostJobValues.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ProjectStatusBarRegistry } from "../../../registries/ProjectStatusBarRegistry.ts";
import { MemberFeedHub } from "../../../services/MemberFeedHub.ts";
import { useMemberFeed } from "../../shared/useMemberFeed.ts";
import StatusBarAgentQuota from "./StatusBarAgentQuota.tsx";
import StatusBarCoverage from "./StatusBarCoverage.tsx";
import StatusBarMachines from "./StatusBarMachines.tsx";
import StatusBarPullRequests from "./StatusBarPullRequests.tsx";

/**
 * Desktop-only VS Code-style project status bar (#Q5518): full-bleed 26px
 * chrome strip pinned to the bottom of the project frame (spanning sidebar +
 * main canvas).
 *
 * Displays strictly non-duplicate project signals:
 * - Left: connected repo PRs (+ Land action when Prompts is enabled), default
 *   agent quota, machines online/offline, plus any registered left segments.
 * - Right: registered right segments (`@lore/plan` active release,
 *   `@lore/ship` apps health), and quality coverage.
 *
 * Never mounts or fetches on mobile (`useIsMobile()`), never blind-polls
 * (refreshes on `job.changed` frames and socket reconnects), and auto-hides
 * completely via `.lore-project-status-bar:has([data-status-bar-item])` when
 * zero segments are visible.
 */
const ProjectStatusBar = () => {
  const { tr } = useI18n();
  const isMobile = useIsMobile();
  const [project] = useStore(currentProjectAtom);
  const registry = useInject(ProjectStatusBarRegistry);
  const hub = useInject(MemberFeedHub);
  const api = useClient<ProjectStatusBarController>();

  const projectId = project?.id;
  const enabled = !isMobile && projectId !== undefined;

  const status = useQuery(
    {
      enabled,
      key: ["project-status-bar", projectId],
      staleTime: [60, "seconds"],
      keepPreviousData: true,
      handler: () =>
        api.getProjectStatusBar({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [api, projectId, enabled],
  );

  useMemberFeed<{ projectId?: number }>(
    HOST_JOB_CHANGED,
    (frame) => {
      if (!enabled || (frame.projectId && frame.projectId !== projectId)) {
        return;
      }
      hub.refresh(["project-status-bar", projectId]);
    },
    () => {
      if (enabled) {
        hub.refresh(["project-status-bar", projectId]);
      }
    },
  );

  if (isMobile || !project) {
    return null;
  }

  const leftItems = registry.items("left");
  const rightItems = registry.items("right");
  const data = status.data;

  // Interleave core left segments with registered left segments by numeric
  // order (#Q5581): pull-requests (10), prompt-jobs (20), agent-quota (30),
  // machines (40). Core segments keep sharing `getProjectStatusBar` data.
  const leftSegments = [
    {
      key: "pull-requests",
      order: 10,
      node: (
        <StatusBarPullRequests key="pull-requests" data={data?.pullRequests} />
      ),
    },
    {
      key: "agent-quota",
      order: 30,
      node: <StatusBarAgentQuota key="agent-quota" data={data?.agentQuota} />,
    },
    {
      key: "machines",
      order: 40,
      node: <StatusBarMachines key="machines" data={data?.machines} />,
    },
    ...leftItems.map((entry) => {
      const Item = entry.component;
      return {
        key: entry.key,
        order: entry.order,
        node: <Item key={entry.key} />,
      };
    }),
  ].sort((a, b) => a.order - b.order);

  return (
    <footer
      aria-label={tr("statusBar.ariaLabel")}
      data-testid="project-status-bar"
      className="lore-project-status-bar chrome border-border/80 h-[26px] shrink-0 items-center justify-between overflow-hidden border-t"
    >
      <div className="lore-project-status-bar-left no-scrollbar flex min-w-0 items-center overflow-x-auto">
        {leftSegments.map((segment) => segment.node)}
      </div>
      <div className="lore-project-status-bar-right flex shrink-0 items-center">
        {rightItems.map((entry) => {
          const Item = entry.component;
          return <Item key={entry.key} />;
        })}
        <StatusBarCoverage data={data?.coverage} />
      </div>
    </footer>
  );
};

export default ProjectStatusBar;
