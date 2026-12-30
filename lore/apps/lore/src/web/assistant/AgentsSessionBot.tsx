import { cn, Tooltip, TooltipContent, TooltipTrigger } from "@alepha/ui";
import { BotAvatar } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import JobSessionBolt from "./JobSessionBolt.tsx";
import type { JobSessionState } from "./jobSessionState.ts";

export interface AgentsSessionBotProps {
  name: string;
  sprite?: string;
  /**
   * A built-in's handle.
   */
  builtin?: string;
  /**
   * The state of a job's session, which the project shares; absent on a chat,
   * which is its member's alone.
   */
  job?: JobSessionState;
}

/**
 * The bot of a session's row (#Q5958): its picture, which names it and says
 * who sees the session, on hover and to a screen reader. A job's carries the
 * bolt (#Q6118), and its name says the job's state too.
 */
const AgentsSessionBot = (props: AgentsSessionBotProps) => {
  const { tr } = useI18n();
  const says = props.job
    ? [tr("assistant.session.audience.project"), tr(JOB_LABELS[props.job])]
    : [tr("assistant.session.audience.you")];
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            aria-label={[props.name, ...says].join(", ")}
            data-testid="assistant-rail-bot"
            className="relative inline-flex size-4 shrink-0"
          />
        }
      >
        <BotAvatar
          name={props.name}
          sprite={props.sprite}
          builtin={props.builtin}
          className={cn(
            "size-4 rounded-[4px]",
            props.job && BOLT_NOTCH,
            props.job === "cancelled" && "opacity-40",
          )}
        />
        {props.job && (
          <JobSessionBolt
            state={props.job}
            className="absolute top-[9px] left-[9px]"
          />
        )}
      </TooltipTrigger>
      <TooltipContent>{[props.name, ...says].join(" · ")}</TooltipContent>
    </Tooltip>
  );
};

/**
 * The corner of the 16px picture cut away under the bolt, one pixel clear of
 * it: a cut and not a ring, since a ring would have to follow the row's
 * background, which changes on hover and when it is selected.
 */
const BOLT_NOTCH = "[clip-path:path('M0_0H16V8H10A2_2_0_0_0_8_10V16H0Z')]";

const JOB_LABELS = {
  queued: "assistant.session.job.queued",
  running: "assistant.session.job.running",
  waiting: "assistant.session.job.waiting",
  silent: "assistant.session.job.silent",
  done: "assistant.session.job.done",
  failed: "assistant.session.job.failed",
  cancelled: "assistant.session.job.cancelled",
} as const satisfies Record<JobSessionState, string>;

export default AgentsSessionBot;
