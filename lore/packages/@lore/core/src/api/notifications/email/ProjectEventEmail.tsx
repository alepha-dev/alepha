import type { NotificationBodyExtras } from "alepha/api/notifications";

import type { ProjectEventNotification } from "../../schemas/projectEventNotificationSchema.ts";
import type { LoreEmailRenderContext } from "./LoreEmail.ts";
import { LoreEmailButton } from "./LoreEmailButton.tsx";
import { LoreEmailCallout } from "./LoreEmailCallout.tsx";
import { LoreEmailHeading } from "./LoreEmailHeading.tsx";
import { LoreEmailLayout } from "./LoreEmailLayout.tsx";
import { LoreEmailMeta } from "./LoreEmailMeta.tsx";

export interface ProjectEventEmailProps
  extends
    ProjectEventNotification,
    NotificationBodyExtras,
    LoreEmailRenderContext {}

/**
 * Project-event email template rendered on `LoreEmailLayout` (#Q5405).
 */
export const ProjectEventEmail = (props: ProjectEventEmailProps) => {
  const links = [
    ...(props.manageUrl
      ? [{ label: "Manage notifications", href: props.manageUrl }]
      : []),
    ...(props.unsubscribeUrl
      ? [{ label: "Unsubscribe", href: props.unsubscribeUrl }]
      : []),
  ];

  return (
    <LoreEmailLayout
      baseUrl={props.baseUrl}
      preview={props.text}
      projectTitle={props.projectTitle}
      badge={props.badge}
      footer={
        <LoreEmailMeta
          text={`You are notified of this in ${props.projectTitle}'s notification settings.`}
          links={links}
        />
      }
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
