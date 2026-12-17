import { Button, Section } from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";

import { LORE_EMAIL_COLORS, LORE_EMAIL_FONTS } from "./loreEmailTheme.ts";

export interface LoreEmailButtonProps {
  href: string;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Primary monochrome call-to-action button (`#18181b` on `#ffffff` in light
 * mode, inverted in dark mode via `.lore-cta`).
 */
export const LoreEmailButton = (props: LoreEmailButtonProps) => (
  <Section style={{ margin: "24px 0 0", ...props.style }}>
    <Button
      href={props.href}
      className="lore-cta"
      style={{
        display: "inline-block",
        backgroundColor: LORE_EMAIL_COLORS.light.ctaBg,
        color: LORE_EMAIL_COLORS.light.ctaText,
        fontFamily: LORE_EMAIL_FONTS.sans,
        fontSize: "14px",
        fontWeight: 500,
        lineHeight: "20px",
        textDecoration: "none",
        borderRadius: "8px",
        padding: "10px 18px",
      }}
    >
      {props.children}
    </Button>
  </Section>
);
