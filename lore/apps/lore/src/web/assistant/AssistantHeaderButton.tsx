import {
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import {
  currentProjectAtom,
  lastModePath,
  sidePanelAtom,
} from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter, useRouterState } from "alepha/react/router";
import { BotMessageSquare } from "lucide-react";

import {
  assistantActivityAtom,
  assistantOpenAtom,
  isAgentsRoute,
} from "./assistantOpenAtom.ts";
import { useAssistantStatus } from "./useAssistantStatus.ts";

/**
 * What the closed agent button says beside "Talk to Lore".
 */
const ACTIVITY_LABEL = {
  running: "assistant.activity.running",
  waiting: "assistant.activity.waiting",
  unread: "assistant.activity.unread",
} as const;

/**
 * The header's floating agent toggle (#Q3211, #Q5580), registered on core's
 * `ShellExtensionRegistry`: draws `BotMessageSquare` once `getAssistantStatus`
 * says the agent answers, hidden while loading and on error, and absent from a
 * page with no project (#Q4793). Inside a project it is OFF, with a tooltip
 * saying why, for a reader who may not chat (#Q4783).
 *
 * On Project and Chat pages it toggles the floating card. On an Agents route
 * it floats the current conversation and returns to the last Project page
 * (falling back to the dashboard), suppressing the unread dot while the
 * conversation is already on screen.
 */
const AssistantHeaderButton = () => {
  const { tr } = useI18n();
  const { enabled, allowed } = useAssistantStatus();
  const [open, setOpen] = useStore(assistantOpenAtom);
  const [activity] = useStore(assistantActivityAtom);
  const [project] = useStore(currentProjectAtom);
  const [, setSidePanel] = useStore(sidePanelAtom);
  const routerState = useRouterState();
  // Cross-module route name (`projectDashboard`) lives on `CoreRouter`.
  const router = useRouter<any>();

  // Home, the account pages and every other off-project header draw no
  // button at all (#Q4793): there is nothing to talk about there.
  if (!enabled || project?.id === undefined) {
    return null;
  }

  // Off, and why (#Q4783): a role that may not chat would not change by
  // opening another project.
  const off = allowed ? undefined : tr("assistant.offRole");
  if (off) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              variant="minimal"
              size="icon"
              aria-label={`${tr("assistant.open")} · ${off}`}
              aria-disabled="true"
              data-testid={AssistantHeaderButton.TEST_ID}
              data-off="role"
              // `aria-disabled` rather than `disabled`, so the tooltip still
              // opens on hover and focus and says why; the Button's own
              // `aria-disabled:pointer-events-none` would swallow the hover.
              className="text-muted-foreground relative me-1.5 cursor-not-allowed opacity-60 aria-disabled:pointer-events-auto"
              onClick={(event) => event.preventDefault()}
            >
              <span className="relative grid size-4 place-items-center">
                <BotMessageSquare className="size-4" />
              </span>
            </Button>
          }
        />
        <TooltipContent>{off}</TooltipContent>
      </Tooltip>
    );
  }

  const onAgentsRoute = isAgentsRoute(routerState.name);
  // Open, or already reading the conversation on an Agents route: suppress the
  // unread dot since the answer is already on screen (#Q5580).
  const shown = open
    ? "idle"
    : onAgentsRoute && activity === "unread"
      ? "idle"
      : (activity ?? "idle");
  const label = onAgentsRoute
    ? tr("assistant.float")
    : shown === "idle"
      ? tr("assistant.open")
      : `${tr("assistant.open")} · ${tr(ACTIVITY_LABEL[shown])}`;

  const handleClick = () => {
    if (onAgentsRoute) {
      setSidePanel({ panel: "assistant" });
      setOpen(true);
      const remembered = lastModePath(project.slug, "project");
      if (remembered) {
        void router.push(remembered);
        return;
      }
      void router.push("projectDashboard", {
        params: { projectSlug: project.slug },
      });
      return;
    }
    // One panel on the right at a time (#Q4515): opening the agent closes a
    // watched job.
    if (!open) setSidePanel({ panel: "assistant" });
    setOpen(!open);
  };

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            aria-label={label}
            aria-pressed={open && !onAgentsRoute}
            data-testid={AssistantHeaderButton.TEST_ID}
            data-activity={shown}
            // The cluster's `gap-1` reads as cramped against the round
            // account avatar that follows (#Q3235).
            className="relative me-1.5"
            onClick={handleClick}
          >
            <span className="relative grid size-4 place-items-center">
              <BotMessageSquare className="size-4" />
              {shown === "running" && (
                <svg
                  className="text-primary pointer-events-none absolute -inset-1.5 size-7 motion-safe:animate-spin"
                  viewBox="0 0 36 36"
                  aria-hidden="true"
                  data-testid="assistant-button-ring"
                >
                  <circle
                    cx="18"
                    cy="18"
                    r="16"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeDasharray="28 100"
                  />
                </svg>
              )}
            </span>
            {(shown === "unread" || shown === "waiting") && (
              <span
                aria-hidden="true"
                data-testid="assistant-button-dot"
                className={cn(
                  "ring-background absolute top-1 right-1 size-2 rounded-full ring-2",
                  shown === "waiting" ? "bg-warning" : "bg-primary",
                )}
              >
                {/* A halo pulsing out of it, so the eye finds it. */}
                <span
                  className={cn(
                    "absolute inset-0 rounded-full opacity-75 motion-safe:animate-ping",
                    shown === "waiting" ? "bg-warning" : "bg-primary",
                  )}
                />
              </span>
            )}
          </Button>
        }
      />
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
};

/**
 * The button's test id, which the card also finds it by, to give it the
 * focus when the card closes.
 */
AssistantHeaderButton.TEST_ID = "assistant-button";

export default AssistantHeaderButton;
