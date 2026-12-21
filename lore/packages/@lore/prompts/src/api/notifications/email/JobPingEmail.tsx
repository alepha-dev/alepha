import {
  LoreEmailButton,
  LoreEmailCallout,
  LoreEmailHeading,
  LoreEmailLayout,
  LoreEmailMeta,
  type LoreEmailRenderContext,
} from "@lore/core/api";
import type { ProjectEventNotification } from "@lore/core/schemas";

import { JobPingNotifications } from "../JobPingNotifications.ts";

export interface JobPingEmailProps
  extends ProjectEventNotification, LoreEmailRenderContext {}

/**
 * The end of one job, for the member who asked to be told of it (#Q5897).
 */
export const JobPingEmail = (props: JobPingEmailProps) => {
  return (
    <LoreEmailLayout
      baseUrl={props.baseUrl}
      preview={props.text}
      projectTitle={props.projectTitle}
      badge={props.badge}
      footer={<LoreEmailMeta text={JobPingNotifications.WHY} />}
    >
      <LoreEmailHeading>{props.title}</LoreEmailHeading>
      <LoreEmailCallout
        tone={props.badge?.tone === "error" ? "error" : "neutral"}
      >
        {props.text}
      </LoreEmailCallout>
      <LoreEmailButton href={props.url}>Open in Lore →</LoreEmailButton>
    </LoreEmailLayout>
  );
};
