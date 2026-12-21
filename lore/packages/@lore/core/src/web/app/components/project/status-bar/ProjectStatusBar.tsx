import { useIsMobile } from "@alepha/ui";
import { useInject, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";

import { HOST_JOB_CHANGED } from "../../../../../api/schemas/hostJobValues.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { ProjectStatusBarRegistry } from "../../../registries/ProjectStatusBarRegistry.ts";
import { MemberFeedHub } from "../../../services/MemberFeedHub.ts";
import { useMemberFeed } from "../../shared/useMemberFeed.ts";
import StatusBarAgentQuota from "./StatusBarAgentQuota.tsx";
import StatusBarCoverage from "./StatusBarCoverage.tsx";
import StatusBarMachines from "./StatusBarMachines.tsx";
import { useProjectStatusBar } from "./useProjectStatusBar.ts";

/**
 * Desktop-only VS Code-style project status bar (#Q5518): full-bleed 26px
 * chrome strip pinned to the bottom of the project frame (spanning sidebar +
 * main canvas).
 *
 * Displays strictly non-duplicate project signals:
 * - Left: default agent quota, machines online/offline, plus any registered
 *   left segments (`@lore/prompts` jobs, whose popover also shows what is
 *   landing and **Land now**, #Q5846).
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

  const projectId = project?.id;
  const enabled = !isMobile && projectId !== undefined;

  const status = useProjectStatusBar(projectId, enabled);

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
  // order (#Q5581): prompt-jobs (20), agent-quota (30), machines (40). The
  // landing segment (10) is gone: the jobs popover shows it (#Q5846). Core
  // segments keep sharing `getProjectStatusBar` data.
  const leftSegments = [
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
