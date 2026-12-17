import {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  LoreEmailButton,
  LoreEmailHeading,
  LoreEmailLayout,
  LoreEmailMeta,
  type LoreEmailRenderContext,
  LoreEmailText,
} from "@lore/core/api";
import type { NotificationBodyExtras } from "alepha/api/notifications";

import type { QuestReminderNotification } from "../../schemas/questReminderNotificationSchema.ts";

export interface QuestReminderEmailProps
  extends
    QuestReminderNotification,
    NotificationBodyExtras,
    LoreEmailRenderContext {}

/**
 * Quest reminder email rendered on `LoreEmailLayout` (#Q5406).
 */
export const QuestReminderEmail = (props: QuestReminderEmailProps) => {
  const baseUrl = props.baseUrl.trim().replace(/\/+$/, "");
  const links = [
    ...(baseUrl
      ? [
          {
            label: "Manage notifications",
            href: `${baseUrl}/?account=notifications`,
          },
        ]
      : []),
    ...(props.unsubscribeUrl
      ? [{ label: "Unsubscribe", href: props.unsubscribeUrl }]
      : []),
  ];

  return (
    <LoreEmailLayout
      baseUrl={props.baseUrl}
      preview={`${props.reference} ${props.title} is still yours and still open.`}
      projectTitle={props.projectTitle}
      badge={{ tone: "warning", label: "Reminder" }}
      footer={
        <LoreEmailMeta
          text="You receive this reminder because you set one on this quest."
          links={links}
        />
      }
    >
      <LoreEmailHeading>
        <span
          className="lore-muted"
          style={{
            color: LORE_EMAIL_COLORS.light.muted,
            fontFamily: LORE_EMAIL_FONTS.mono,
            fontWeight: 500,
            marginRight: "8px",
          }}
        >
          {props.reference}
        </span>
        {props.title}
      </LoreEmailHeading>
      <LoreEmailText>This quest is still yours and still open.</LoreEmailText>
      <LoreEmailButton href={props.url}>Open quest in Lore →</LoreEmailButton>
    </LoreEmailLayout>
  );
};
