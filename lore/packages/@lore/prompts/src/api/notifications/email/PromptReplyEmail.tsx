import {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  LoreEmailButton,
  LoreEmailCallout,
  LoreEmailHeading,
  LoreEmailLayout,
  LoreEmailMeta,
  type LoreEmailRenderContext,
} from "@lore/core/api";
import { formatReference, parseTypedReference } from "@lore/core/schemas";

import type { PromptReplyNotification } from "../../schemas/promptReplyNotificationSchema.ts";

export interface PromptReplyChrome {
  badge: string;
  subject: string;
  open: string;
  cut: string;
  missing: string;
  footer: string;
}

export interface PromptReplyEmailProps
  extends PromptReplyNotification, LoreEmailRenderContext {
  chrome: PromptReplyChrome;
}

/**
 * Final reply email for an agent run that named a member arg (#Q4278, #Q5406).
 *
 * Every visible string arrives through `chrome` so EN/FR localization works
 * without touching the container.
 */
export const PromptReplyEmail = (props: PromptReplyEmailProps) => {
  const preview = props.missing
    ? props.chrome.missing
    : stripMarkdownPreview(props.text) || props.promptTitle;

  return (
    <LoreEmailLayout
      lang={props.lang}
      baseUrl={props.baseUrl}
      preview={preview}
      projectTitle={props.projectTitle}
      badge={{ tone: "success", label: props.chrome.badge }}
      footer={<LoreEmailMeta text={props.chrome.footer} />}
    >
      <LoreEmailHeading>{props.promptTitle}</LoreEmailHeading>
      {props.missing ? (
        <LoreEmailCallout tone="neutral">
          {props.chrome.missing}
        </LoreEmailCallout>
      ) : (
        <div
          className="lore-panel"
          style={{
            backgroundColor: LORE_EMAIL_COLORS.light.surface,
            border: `1px solid ${LORE_EMAIL_COLORS.light.border}`,
            borderRadius: "8px",
            padding: "16px 18px",
            margin: "16px 0 0",
            color: LORE_EMAIL_COLORS.light.prose,
            fontFamily: LORE_EMAIL_FONTS.sans,
            fontSize: "14px",
            lineHeight: "22px",
          }}
          dangerouslySetInnerHTML={{ __html: props.html }}
        />
      )}
      {props.cut ? (
        <LoreEmailCallout tone="neutral">{props.chrome.cut}</LoreEmailCallout>
      ) : null}
      <LoreEmailButton href={props.url}>
        {`${props.chrome.open} →`}
      </LoreEmailButton>
    </LoreEmailLayout>
  );
};

const stripMarkdownPreview = (markdown: string): string =>
  markdown
    .replace(/```[\s\S]*?```/g, (block) =>
      block.replace(/^```[^\n]*\n?/, "").replace(/```$/, ""),
    )
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[\[([^\]\n]+)\]\]/g, (match, body: string) => {
      const ref = parseTypedReference(body);
      return ref ? formatReference(ref.kind, ref.id) : match;
    })
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*]\s+/gm, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/(^|[^*])\*([^*]+)\*/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
