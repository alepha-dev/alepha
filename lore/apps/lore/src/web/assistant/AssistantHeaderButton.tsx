import {
  Button,
  cn,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { currentProjectAtom, type I18n, sidePanelAtom } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { MessageCircle } from "lucide-react";

import {
  assistantActivityAtom,
  assistantOpenAtom,
} from "./assistantOpenAtom.ts";
import { useAssistantStatus } from "./useAssistantStatus.ts";

/**
 * What the closed chat's button says beside "Talk to Lore".
 */
const ACTIVITY_LABEL = {
  running: "assistant.activity.running",
  waiting: "assistant.activity.waiting",
  unread: "assistant.activity.unread",
} as const;

/**
 * The header's assistant toggle (#Q3211), registered on core's
 * `ShellExtensionRegistry`: shown once `aiAssistantStatus` says the
 * assistant answers, hidden while loading and on error, and absent from a
 * page with no project, since a turn runs inside one only (#Q4793). Inside a
 * project it is OFF, with a tooltip saying why, for a reader who may not
 * chat, a guest (#Q4783).
 *
 * Closing the chat never stops Lore (#Q4563), so while it is closed the
 * button says what she is doing, as the jobs robot beside it does: a ring
 * turning around the bubble while she answers, then a pulsing dot once the
 * answer waits to be read (a warning dot while a write waits for approval). The
 * tooltip says it in words. No motion under reduced motion. The floating
 * card gives this button the focus when it closes.
 */
const AssistantHeaderButton = () => {
  const { tr } = useI18n<I18n, "en">();
  const { enabled, allowed } = useAssistantStatus();
  const [open, setOpen] = useStore(assistantOpenAtom);
  const [activity] = useStore(assistantActivityAtom);
  const [project] = useStore(currentProjectAtom);
  const [, setSidePanel] = useStore(sidePanelAtom);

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
                <MessageCircle className="size-4" />
              </span>
            </Button>
          }
        />
        <TooltipContent>{off}</TooltipContent>
      </Tooltip>
    );
  }

  // Open, the panel itself shows what Lore does.
  const shown = open ? "idle" : (activity ?? "idle");
  const label =
    shown === "idle"
      ? tr("assistant.open")
      : `${tr("assistant.open")} · ${tr(ACTIVITY_LABEL[shown])}`;

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="minimal"
            size="icon"
            aria-label={label}
            aria-pressed={open}
            data-testid={AssistantHeaderButton.TEST_ID}
            data-activity={shown}
            // The cluster's `gap-1` reads as cramped against the round
            // account avatar that follows (#Q3235).
            className="relative me-1.5"
            onClick={() => {
              // One panel on the right at a time (#Q4515): opening the
              // assistant closes a watched job.
              if (!open) setSidePanel({ panel: "assistant" });
              setOpen(!open);
            }}
          >
            {/* A chat bubble (#Q4562): the jobs button beside it is a
                robot, and a sparkle read as a gadget. */}
            <span className="relative grid size-4 place-items-center">
              <MessageCircle className="size-4" />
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
 * The button's test id, which the chat also finds it by, to give it the
 * focus when the card closes.
 */
AssistantHeaderButton.TEST_ID = "assistant-button";

export default AssistantHeaderButton;
