import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Ellipsis, ShieldCheck, UserCheck, UserPlus } from "lucide-react";

import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";
import { feedbackReporterName } from "./feedbackReporterName.ts";

export interface FeedbackTrustButtonProps {
  feedback: FeedbackResource;
  /**
   * Any triage verb of the header is running, these included: the
   * whole group waits.
   */
  disabled?: boolean;
  trustingItem?: boolean;
  trustingReporter?: boolean;
  invitingReporter?: boolean;
  /**
   * The item itself waits for a member's trust: untrusted, not trusted yet,
   * pending. Without it only the reporter actions are offered (#Q4786).
   */
  trustItem?: boolean;
  /**
   * The reporter is not trusted in the project yet. Without it only the
   * item's trust or invite is offered.
   */
  trustReporter?: boolean;
  /**
   * The caller can invite members and this reporter is neither already a
   * project member nor already invited (#Q5567).
   */
  inviteReporter?: boolean;
  onTrustItem: () => void;
  onTrustReporter: () => void;
  onInviteReporter?: () => void;
}

/**
 * The detail header's trust and invite control (#Q4216, #Q4725, #Q5567):
 * **Trust** trusts this item, and the `...` beside it opens a menu with
 * **Trust <reporter>** and **Invite <reporter>** whenever applicable, so the
 * header stays compact. The writes are the header's, so its other verbs wait
 * for them.
 *
 * Each action shows only while it has something to do (#Q4786, #Q5567):
 * without item-level Trust, **Trust <reporter>** and/or **Invite <reporter>**
 * appear directly in the header.
 */
const FeedbackTrustButton = (props: FeedbackTrustButtonProps) => {
  const { tr } = useI18n();
  const reporterName = feedbackReporterName(
    props.feedback,
    tr("feedback.trust.reporter.someone"),
  );

  const trustItem = props.trustItem ?? true;
  const trustReporter = props.trustReporter ?? true;
  const inviteReporter =
    (props.inviteReporter ?? false) && !!props.onInviteReporter;
  if (!trustItem && !trustReporter && !inviteReporter) return null;

  // No item-level Trust button (#Q4786, #Q5567): show the applicable reporter
  // actions directly in the header.
  if (!trustItem) {
    return (
      <div className="flex shrink-0 items-center gap-1.5">
        {trustReporter && (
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
        )}
        {inviteReporter && (
          <Button
            variant="outlined"
            size="sm"
            className="shrink-0"
            onClick={props.onInviteReporter}
            disabled={props.disabled}
            loading={props.invitingReporter}
            title={tr("feedback.invite.reporter.description")}
            data-testid="feedback-invite-reporter"
          >
            <UserPlus className="size-4" />
            {tr("feedback.invite.reporter", { args: [reporterName] })}
          </Button>
        )}
      </div>
    );
  }

  const hasMore = trustReporter || inviteReporter;

  return (
    <div
      className="flex shrink-0 items-stretch"
      data-testid="feedback-trust-group"
    >
      <Button
        variant="outlined"
        size="sm"
        className={hasMore ? "rounded-r-none" : undefined}
        onClick={props.onTrustItem}
        disabled={props.disabled}
        loading={props.trustingItem}
        title={tr("feedback.trust.description")}
        data-testid="feedback-trust"
      >
        <ShieldCheck className="size-4" />
        {tr("feedback.trust")}
      </Button>
      {hasMore && (
        <DropdownMenu>
          <DropdownMenuTrigger
            render={
              <Button
                variant="outlined"
                size="sm"
                disabled={props.disabled}
                loading={props.trustingReporter || props.invitingReporter}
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
            {trustReporter && (
              <DropdownMenuItem
                onClick={props.onTrustReporter}
                title={tr("feedback.trust.reporter.description")}
                data-testid="feedback-trust-reporter"
              >
                <UserCheck className="size-4" />
                {tr("feedback.trust.reporter", { args: [reporterName] })}
              </DropdownMenuItem>
            )}
            {inviteReporter && (
              <DropdownMenuItem
                onClick={props.onInviteReporter}
                title={tr("feedback.invite.reporter.description")}
                data-testid="feedback-invite-reporter"
              >
                <UserPlus className="size-4" />
                {tr("feedback.invite.reporter", { args: [reporterName] })}
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
};

export default FeedbackTrustButton;
