import type { LoreEmailRenderContext } from "./LoreEmail.ts";
import { LoreEmailButton } from "./LoreEmailButton.tsx";
import { LoreEmailCallout } from "./LoreEmailCallout.tsx";
import { LoreEmailHeading } from "./LoreEmailHeading.tsx";
import { LoreEmailLayout } from "./LoreEmailLayout.tsx";
import { LoreEmailText } from "./LoreEmailText.tsx";

export interface ReportEmailProps extends LoreEmailRenderContext {
  reason: string;
  place: string;
  projectTitle: string;
  url: string;
}

/**
 * Tells an admin that something was reported, rendered on `LoreEmailLayout`.
 * Never what was reported: they read it behind the link, signed in.
 */
export const ReportEmail = (props: ReportEmailProps) => (
  <LoreEmailLayout
    baseUrl={props.baseUrl}
    preview={`Something written in ${props.projectTitle} was reported.`}
    badge={{ tone: "neutral", label: "Report" }}
  >
    <LoreEmailHeading>Content reported</LoreEmailHeading>
    <LoreEmailText>
      A member reported something written in{" "}
      <strong className="lore-text">{props.projectTitle}</strong>.
    </LoreEmailText>
    <LoreEmailCallout tone="neutral">
      {props.place}. Reason: {props.reason}.
    </LoreEmailCallout>
    <LoreEmailButton href={props.url}>Review the report →</LoreEmailButton>
  </LoreEmailLayout>
);
