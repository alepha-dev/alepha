import { TimeAgo, cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link } from "alepha/react/router";
import {
  AlertTriangle,
  Bell,
  Bot,
  Bug,
  Inbox,
  MessageSquare,
  SquareCheckBig,
} from "lucide-react";

import type { DockStatusItem } from "../../../../api/schemas/dockStatusResponseSchema.ts";
import type { ProjectResource } from "../../../../api/schemas/projectResourceSchema.ts";
import type { I18n } from "../../services/I18n.ts";
import {
  capabilityOption,
  hasCapability,
} from "../../services/projectCapabilities.ts";

export interface ProjectRailHoverCardProps {
  project: {
    id: number;
    title: string;
    slug: string;
    lastActivityAt?: string;
    openQuestCount?: number;
    capabilities?: ProjectResource["capabilities"];
  };
  unread?: number;
  status?: DockStatusItem;
  onNavigate?: () => void;
}

/**
 * Interactive hover card body for a docked project icon (#Q5394): project
 * title and relative last activity, clickable live attention rows (running /
 * stalled agents, unread notifications, down monitors, unresolved errors,
 * unread chat), and a capability-gated quick-jump footer.
 */
export const ProjectRailHoverCard = (props: ProjectRailHoverCardProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { project, status } = props;
  const slug = project.slug;
  const caps = { capabilities: project.capabilities ?? [] };

  const unread = props.unread ?? 0;
  const canPrompts = hasCapability(caps, "prompts");
  const canUptime = capabilityOption(caps, "ship", "uptime");
  const canTrack = capabilityOption(caps, "ship", "track");
  const canPlan = hasCapability(caps, "plan");
  const canFeedback = capabilityOption(caps, "plan", "feedback");
  const canChat = hasCapability(caps, "chat");

  const runningJobs = canPrompts ? (status?.runningJobs ?? 0) : 0;
  const stalledJobs = canPrompts ? (status?.stalledJobs ?? 0) : 0;
  const hasAgents = runningJobs > 0 || stalledJobs > 0;
  const agentsText = [
    runningJobs > 0
      ? tr("project.rail.card.agentsRunning", { args: [String(runningJobs)] })
      : "",
    stalledJobs > 0
      ? tr(
          stalledJobs === 1
            ? "project.rail.card.agentsStalled.one"
            : "project.rail.card.agentsStalled",
          { args: [String(stalledJobs)] },
        )
      : "",
  ]
    .filter(Boolean)
    .join(" · ");

  const downMonitors = canUptime ? (status?.downMonitors ?? 0) : 0;
  const openErrors = canTrack ? (status?.openErrors ?? 0) : 0;
  const openFeedback = canFeedback ? (status?.openFeedback ?? 0) : 0;
  const unreadChat = canChat ? (status?.unreadChat ?? 0) : 0;

  const hasAttention =
    hasAgents ||
    unread > 0 ||
    downMonitors > 0 ||
    openErrors > 0 ||
    unreadChat > 0;
  const hasQuickJump = canPlan || canFeedback || canChat || canTrack;

  const rowClass =
    "hover:bg-hover-weak flex items-center gap-2 rounded-md px-2 py-1 text-xs transition-colors";
  const jumpClass =
    "hover:bg-hover-weak text-muted-foreground hover:text-foreground inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs transition-colors";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <Link
          href={`/${slug}`}
          onClick={props.onNavigate}
          className="min-w-0 truncate text-sm font-semibold hover:underline"
          data-testid="project-rail-card-title"
        >
          {project.title}
        </Link>
        {project.lastActivityAt && (
          <TimeAgo
            value={project.lastActivityAt}
            className="text-muted-foreground shrink-0 text-[11px]"
          />
        )}
      </div>

      {hasAttention && (
        <div
          className="flex flex-col gap-0.5"
          data-testid="project-rail-card-attention"
        >
          {hasAgents && (
            <Link
              href={`/${slug}/settings/prompts/jobs`}
              onClick={props.onNavigate}
              className={rowClass}
              data-testid="project-rail-card-agents"
            >
              <Bot
                className={cn(
                  "size-3.5 shrink-0",
                  stalledJobs > 0 ? "text-warning-text" : "text-success-text",
                )}
              />
              <span className="min-w-0 truncate font-medium">{agentsText}</span>
            </Link>
          )}
          {unread > 0 && (
            <Link
              href={`/${slug}?account=inbox`}
              onClick={props.onNavigate}
              className={rowClass}
              data-testid="project-rail-card-unread"
            >
              <Bell className="text-danger-text size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {tr(
                  unread === 1
                    ? "project.rail.card.unread.one"
                    : "project.rail.card.unread",
                  { args: [String(unread)] },
                )}
              </span>
            </Link>
          )}
          {downMonitors > 0 && (
            <Link
              href={`/${slug}/apps`}
              onClick={props.onNavigate}
              className={rowClass}
              data-testid="project-rail-card-monitors"
            >
              <AlertTriangle className="text-danger-text size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {tr(
                  downMonitors === 1
                    ? "project.rail.card.downMonitors.one"
                    : "project.rail.card.downMonitors",
                  { args: [String(downMonitors)] },
                )}
              </span>
            </Link>
          )}
          {openErrors > 0 && (
            <Link
              href={`/${slug}/errors`}
              onClick={props.onNavigate}
              className={rowClass}
              data-testid="project-rail-card-errors"
            >
              <Bug className="text-danger-text size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {tr(
                  openErrors === 1
                    ? "project.rail.card.openErrors.one"
                    : "project.rail.card.openErrors",
                  { args: [String(openErrors)] },
                )}
              </span>
            </Link>
          )}
          {unreadChat > 0 && (
            <Link
              href={`/${slug}/chat`}
              onClick={props.onNavigate}
              className={rowClass}
              data-testid="project-rail-card-chat"
            >
              <MessageSquare className="text-primary size-3.5 shrink-0" />
              <span className="min-w-0 truncate">
                {tr(
                  unreadChat === 1
                    ? "project.rail.card.unreadChat.one"
                    : "project.rail.card.unreadChat",
                  {
                    args: [String(unreadChat)],
                  },
                )}
              </span>
            </Link>
          )}
        </div>
      )}

      {hasQuickJump && (
        <div
          className="flex flex-wrap items-center gap-1 border-t pt-2"
          data-testid="project-rail-card-footer"
        >
          {canPlan && (
            <Link
              href={`/${slug}/quests`}
              onClick={props.onNavigate}
              className={jumpClass}
              data-testid="project-rail-jump-quests"
            >
              <SquareCheckBig className="size-3.5 shrink-0" />
              <span>{tr("project.rail.card.quests")}</span>
              {project.openQuestCount !== undefined && (
                <span className="tabular-nums opacity-75">
                  {project.openQuestCount}
                </span>
              )}
            </Link>
          )}
          {canFeedback && (
            <Link
              href={`/${slug}/feedback`}
              onClick={props.onNavigate}
              className={jumpClass}
              data-testid="project-rail-jump-feedback"
            >
              <Inbox className="size-3.5 shrink-0" />
              <span>{tr("project.rail.card.feedback")}</span>
              {openFeedback > 0 && (
                <span className="tabular-nums opacity-75">{openFeedback}</span>
              )}
            </Link>
          )}
          {canChat && (
            <Link
              href={`/${slug}/chat`}
              onClick={props.onNavigate}
              className={jumpClass}
              data-testid="project-rail-jump-chat"
            >
              <MessageSquare className="size-3.5 shrink-0" />
              <span>{tr("project.rail.card.chat")}</span>
            </Link>
          )}
          {canTrack && (
            <Link
              href={`/${slug}/errors`}
              onClick={props.onNavigate}
              className={jumpClass}
              data-testid="project-rail-jump-errors"
            >
              <Bug className="size-3.5 shrink-0" />
              <span>{tr("project.rail.card.errors")}</span>
              {openErrors > 0 && (
                <span className="tabular-nums opacity-75">{openErrors}</span>
              )}
            </Link>
          )}
        </div>
      )}
    </div>
  );
};
