import {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  type LoreEmailTone,
} from "./loreEmailTheme.ts";

export interface LoreEmailBadgeProps {
  tone: LoreEmailTone;
  label: string;
}

/**
 * Semantic status pill shown in an email header (`Job failed`, `Prompt reply`,
 * `Reminder`, `Invitation`).
 */
export const LoreEmailBadge = (props: LoreEmailBadgeProps) => {
  const palette = LORE_EMAIL_COLORS.light.tones[props.tone];
  return (
    <span
      className={`lore-badge-${props.tone}`}
      style={{
        display: "inline-block",
        padding: "3px 10px",
        borderRadius: "9999px",
        border: `1px solid ${palette.border}`,
        backgroundColor: palette.bg,
        color: palette.text,
        fontFamily: LORE_EMAIL_FONTS.sans,
        fontSize: "12px",
        fontWeight: 600,
        lineHeight: "16px",
        letterSpacing: "0.01em",
        whiteSpace: "nowrap",
      }}
    >
      {props.label}
    </span>
  );
};
