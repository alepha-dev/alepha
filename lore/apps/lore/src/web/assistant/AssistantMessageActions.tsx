import {
  Button,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@alepha/ui";
import { ReportButton } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Check, Copy, ExternalLink } from "lucide-react";
import { useState } from "react";

export interface AssistantMessageActionsProps {
  /**
   * Raw markdown content of the assistant answer, copied on click.
   */
  content: string;
  /**
   * Link to the backing Host Job, present only when the member holds
   * `machine:read` and the answer carries a `jobId` (#Q5420).
   */
  jobUrl?: string;
  /**
   * The answer's message id, to report it to the admins. Absent while there is
   * no message to name.
   */
  reportId?: string;
  /**
   * When the answer was written, shown after the actions as its age
   * ("1 minute ago"), the exact date on hover (#Q5756).
   */
  createdAt?: string;
}

/**
 * Per-answer actions rendered under finished assistant replies in the
 * expanded harness (#Q5420): `Copy` (raw markdown), `View job`
 * (`machine:read` only) and `Report` (#Q6165), then the answer's age. No `Fork` action (review
 * decision #4).
 *
 * Icons with a tooltip and an accessible name each, no text label
 * (#Q5756): a row of bare icons under every reply reads lighter than a row
 * of words.
 */
const AssistantMessageActions = (props: AssistantMessageActionsProps) => {
  const { tr } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(props.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  const copyLabel = copied
    ? tr("assistant.message.copied")
    : tr("assistant.message.copy");
  const viewJobLabel = tr("assistant.message.viewJob");

  return (
    <div
      data-testid="assistant-message-actions"
      className="flex items-center gap-0.5"
    >
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              type="button"
              size="icon-xs"
              variant="minimal"
              aria-label={copyLabel}
              data-testid="assistant-action-copy"
              data-copied={copied || undefined}
              onClick={handleCopy}
              className="text-muted-foreground hover:text-foreground"
            />
          }
        >
          {copied ? (
            <Check className="text-success-text size-3.5" aria-hidden="true" />
          ) : (
            <Copy className="size-3.5" aria-hidden="true" />
          )}
        </TooltipTrigger>
        <TooltipContent>{copyLabel}</TooltipContent>
      </Tooltip>
      {props.jobUrl && (
        <Tooltip>
          <TooltipTrigger
            render={
              <a
                href={props.jobUrl}
                aria-label={viewJobLabel}
                data-testid="assistant-action-view-job"
                className="text-muted-foreground hover:text-foreground hover:bg-hover-weak focus-visible:ring-ring/50 inline-flex size-6 items-center justify-center rounded-md outline-none focus-visible:ring-2"
              />
            }
          >
            <ExternalLink className="size-3.5" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>{viewJobLabel}</TooltipContent>
        </Tooltip>
      )}
      {props.reportId && (
        <ReportButton
          kind="chat-message"
          id={props.reportId}
          size="icon-xs"
          className="text-muted-foreground hover:text-foreground"
        />
      )}
      {props.createdAt && (
        <span
          data-testid="assistant-action-time"
          className="text-muted-foreground ms-1.5 text-xs"
        >
          <TimeAgo value={props.createdAt} live />
        </span>
      )}
    </div>
  );
};

export default AssistantMessageActions;
