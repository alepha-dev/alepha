import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { Ellipsis, ShieldCheck, UserCheck } from "lucide-react";

import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";
import { feedbackReporterName } from "./feedbackReporterName.ts";

export interface FeedbackTrustButtonProps {
  feedback: FeedbackResource;
  /**
   * Any triage verb of the header is running, these two included: the
   * whole group waits.
   */
  disabled?: boolean;
  trustingItem?: boolean;
  trustingReporter?: boolean;
  /**
   * The item itself waits for a member's trust: untrusted, not trusted yet,
   * pending. Without it only the reporter's trust is offered (#Q4786).
   */
  trustItem?: boolean;
  /**
   * The reporter is not trusted in the project yet. Without it only the
   * item's trust is offered.
   */
  trustReporter?: boolean;
  onTrustItem: () => void;
  onTrustReporter: () => void;
}

/**
 * The detail header's trust control (#Q4216, #Q4725): **Trust** trusts this
 * item, and the `...` beside it opens a menu whose one item, **Trust
 * <reporter>**, trusts the person, their pending items in the project now
 * and what they send later. One split button, so the header does not grow a
 * second full button. The writes are the header's, so its other verbs wait
 * for them.
 *
 * Each half shows only while it has something to do (#Q4786): Trust alone
 * once the reporter is trusted, and **Trust <reporter>** alone on an item
 * already trusted or no longer pending whose reporter is not.
 */
const FeedbackTrustButton = (props: FeedbackTrustButtonProps) => {
  const { tr } = useI18n<I18n, "en">();
  const reporterName = feedbackReporterName(
    props.feedback,
    tr("feedback.trust.reporter.someone"),
  );

  const trustItem = props.trustItem ?? true;
  const trustReporter = props.trustReporter ?? true;
  if (!trustItem && !trustReporter) return null;

  // An item trusted already, or no longer pending, whose reporter is not
  // (#Q4786): the reporter's trust alone, as one button.
  if (!trustItem) {
    return (
      <Button
        variant="outlined"
        size="sm"
        className="shrink-0"
        onClick={props.onTrustReporter}
        disabled={props.disabled}
        loading={props.trustingReporter}
        title={tr("feedback.trust.reporter.description")}
        data-testid="feedback-trust-reporter"
      >
        <UserCheck className="size-4" />
        {tr("feedback.trust.reporter", { args: [reporterName] })}
      </Button>
    );
  }

  return (
    <div
      className="flex shrink-0 items-stretch"
      data-testid="feedback-trust-group"
    >
      <Button
        variant="outlined"
        size="sm"
        className={trustReporter ? "rounded-r-none" : undefined}
        onClick={props.onTrustItem}
        disabled={props.disabled}
        loading={props.trustingItem}
        title={tr("feedback.trust.description")}
        data-testid="feedback-trust"
      >
        <ShieldCheck className="size-4" />
        {tr("feedback.trust")}
      </Button>
      {trustReporter && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outlined"
                size="sm"
                disabled={props.disabled}
                loading={props.trustingReporter}
                aria-label={tr("feedback.trust.more")}
                title={tr("feedback.trust.more")}
                className="-ml-px rounded-l-none px-2"
                data-testid="feedback-trust-more"
              />
            }
          >
            <Ellipsis className="size-4" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              onClick={props.onTrustReporter}
              title={tr("feedback.trust.reporter.description")}
              data-testid="feedback-trust-reporter"
            >
              <UserCheck className="size-4" />
              {tr("feedback.trust.reporter", { args: [reporterName] })}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};

export default FeedbackTrustButton;
