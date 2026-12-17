import { Button } from "@alepha/ui";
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
}

/**
 * Per-answer actions rendered under finished assistant replies in the
 * expanded harness (#Q5420): `Copy` (raw markdown) and `View job`
 * (`machine:read` only). No `Fork` action (review decision #4).
 */
const AssistantMessageActions = (props: AssistantMessageActionsProps) => {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    void navigator.clipboard?.writeText(props.content).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    });
  };

  return (
    <div
      data-testid="assistant-message-actions"
      className="flex items-center gap-1"
    >
      <Button
        type="button"
        size="xs"
        variant="minimal"
        data-testid="assistant-action-copy"
        onClick={handleCopy}
        className="text-muted-foreground hover:text-foreground h-6 gap-1 px-1.5 text-xs"
      >
        {copied ? (
          <Check className="text-success-text size-3" aria-hidden="true" />
        ) : (
          <Copy className="size-3" aria-hidden="true" />
        )}
        <span>{copied ? "Copied" : "Copy"}</span>
      </Button>
      {props.jobUrl && (
        <a
          href={props.jobUrl}
          data-testid="assistant-action-view-job"
          className="text-muted-foreground hover:text-foreground hover:bg-hover-weak inline-flex h-6 items-center gap-1 rounded px-1.5 text-xs"
        >
          <ExternalLink className="size-3" aria-hidden="true" />
          <span>View job</span>
        </a>
      )}
    </div>
  );
};

export default AssistantMessageActions;
