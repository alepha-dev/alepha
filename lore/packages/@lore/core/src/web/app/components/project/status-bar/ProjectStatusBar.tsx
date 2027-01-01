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
 * VS Code-style project status bar (#Q5518): full-bleed 26px chrome strip
 * pinned to the bottom of the project frame (spanning sidebar + main
 * canvas). On a phone (#Q5842) it shows its right part only, each segment
 * in its compact form, above the bottom safe area.
 *
 * Displays strictly non-duplicate project signals:
 * - Left (#Q6832), what the project is: registered left segments
 *   (`@lore/plan` active release, `@lore/ship` apps health), and quality
 *   coverage.
 * - Right, what works on it: registered right segments (`@lore/prompts` jobs,
 *   whose popover also shows what is landing and **Land now**, #Q5846),
 *   default agent quota, machines online/offline.
 *
 * Never blind-polls (refreshes on `job.changed` frames and socket
 * reconnects), and auto-hides completely via
 * `.lore-project-status-bar:has([data-status-bar-item])` when zero segments
 * are visible.
 */
const ProjectStatusBar = () => {
  const { tr } = useI18n();
  const isMobile = useIsMobile();
  const [project] = useStore(currentProjectAtom);
  const registry = useInject(ProjectStatusBarRegistry);
  const hub = useInject(MemberFeedHub);

  const projectId = project?.id;
  const enabled = projectId !== undefined;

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

  if (!project) {
    return null;
  }

  const leftItems = registry.items("left");
  const rightItems = registry.items("right");
  const data = status.data;

  // Interleave core right segments with registered right segments by numeric
  // order (#Q5581): prompt-jobs (20), agent-quota (30), machines (40). The
  // landing segment (10) is gone: the jobs popover shows it (#Q5846). Core
  // segments keep sharing `getProjectStatusBar` data.
  const rightSegments = [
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
    ...rightItems.map((entry) => {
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
      {/* Desktop only (#Q5842): a phone keeps the right part, which fits, at
          the start of the bar. Not mounted there, so its segments fetch
          nothing and cannot keep an otherwise empty bar showing; hidden in
          CSS as well for the first paint, before the viewport is known. */}
      {!isMobile && (
        <div className="lore-project-status-bar-left hidden shrink-0 items-center md:flex">
          {leftItems.map((entry) => {
            const Item = entry.component;
            return <Item key={entry.key} />;
          })}
          <StatusBarCoverage data={data?.coverage} />
        </div>
      )}
      <div className="lore-project-status-bar-right no-scrollbar flex min-w-0 items-center overflow-x-auto">
        {rightSegments.map((segment) => segment.node)}
      </div>
    </footer>
  );
};

export default ProjectStatusBar;
