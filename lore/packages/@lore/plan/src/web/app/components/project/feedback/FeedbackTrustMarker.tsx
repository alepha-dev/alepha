import { Tooltip, TooltipContent, TooltipTrigger, cn } from "@alepha/ui";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";
import { ShieldAlert, ShieldCheck } from "lucide-react";

import type { FeedbackResource } from "../../../../../api/schemas/feedbackResourceSchema.ts";

export interface FeedbackTrustMarkerProps {
  feedback: Pick<FeedbackResource, "untrusted" | "trustedAt" | "truster">;
  /**
   * `feedback-untrusted` on the detail, `feedback-card-untrusted` on the
   * list card: the specs find the marker by it.
   */
  testId: string;
  /**
   * A 12 px shield, for the list card's meta line beside its 12 px clock.
   * The detail header's is 16 px.
   */
  small?: boolean;
}

/**
 * A feedback item written outside the team (#Q3987), as a shield icon with a
 * tooltip (#Q4726): orange `ShieldAlert` until a member trusted it (#Q4216),
 * then a muted `ShieldCheck` naming who did.
 *
 * An icon rather than a chip, because the untrusted marker used to be a
 * second uppercase orange chip beside the PENDING status chip, and the two
 * read as one tag repeated. The errors inbox draws its trust state the same
 * way (#Q4242).
 *
 * Draws nothing for an item the team wrote.
 */
const FeedbackTrustMarker = (props: FeedbackTrustMarkerProps) => {
  const { tr } = useI18n<I18n, "en">();
  const { feedback } = props;
  if (!feedback.untrusted) return null;
  const trusted = !!feedback.trustedAt;
  const size = props.small ? "size-3" : "size-4";
  const label = trusted
    ? tr("feedback.trusted", {
        args: [feedback.truster?.name ?? tr("feedback.trusted.someone")],
      })
    : tr("feedback.untrusted");
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            className="inline-flex shrink-0"
            role="img"
            aria-label={label}
            data-testid={props.testId}
            data-trusted={trusted ? "true" : "false"}
          />
        }
      >
        {trusted ? (
          <ShieldCheck className={cn("text-muted-foreground", size)} />
        ) : (
          <ShieldAlert
            className={cn("text-amber-600 dark:text-amber-400", size)}
          />
        )}
      </TooltipTrigger>
      <TooltipContent className="max-w-xs">
        {trusted ? (
          label
        ) : (
          <span className="flex flex-col gap-0.5">
            <span className="font-semibold">{label}</span>
            <span>{tr("feedback.untrusted.description")}</span>
          </span>
        )}
      </TooltipContent>
    </Tooltip>
  );
};

export default FeedbackTrustMarker;
