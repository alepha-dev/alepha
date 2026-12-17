import { Section } from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";

import {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  type LoreEmailTone,
} from "./loreEmailTheme.ts";

export interface LoreEmailCalloutProps {
  tone?: LoreEmailTone;
  /**
   * Render the callout body in a monospace stack. Defaults to `true` when
   * `tone === "error"`, `false` otherwise.
   */
  mono?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Recessed callout panel for diagnostic event text, truncation notices and
 * invitation metadata. `tone="error"` adds a left accent bar and monospace
 * typography.
 */
export const LoreEmailCallout = (props: LoreEmailCalloutProps) => {
  const tone: LoreEmailTone = props.tone ?? "neutral";
  const mono = props.mono ?? tone === "error";
  const palette = LORE_EMAIL_COLORS.light.tones[tone];
  const isNeutral = tone === "neutral";

  return (
    <Section
      className={`lore-callout-${tone}`}
      style={{
        backgroundColor: isNeutral
          ? LORE_EMAIL_COLORS.light.surface
          : palette.bg,
        border: `1px solid ${isNeutral ? LORE_EMAIL_COLORS.light.border : palette.border}`,
        ...(isNeutral ? {} : { borderLeft: `3px solid ${palette.accent}` }),
        borderRadius: "8px",
        padding: "14px 16px",
        margin: "16px 0 0",
        color: palette.calloutText,
        ...props.style,
      }}
    >
      <div
        style={{
          margin: 0,
          fontFamily: mono ? LORE_EMAIL_FONTS.mono : LORE_EMAIL_FONTS.sans,
          fontSize: mono ? "13px" : "14px",
          lineHeight: mono ? "20px" : "22px",
          color: "inherit",
        }}
      >
        {props.children}
      </div>
    </Section>
  );
};
