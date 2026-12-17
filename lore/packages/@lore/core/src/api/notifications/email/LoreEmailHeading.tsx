import { Heading } from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";

import { LORE_EMAIL_COLORS, LORE_EMAIL_FONTS } from "./loreEmailTheme.ts";

export interface LoreEmailHeadingProps {
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Primary `<h1>` heading inside a `LoreEmailLayout` card.
 */
export const LoreEmailHeading = (props: LoreEmailHeadingProps) => (
  <Heading
    as="h1"
    className="lore-text"
    style={{
      margin: "0 0 12px",
      fontFamily: LORE_EMAIL_FONTS.sans,
      fontSize: "20px",
      fontWeight: 600,
      lineHeight: "28px",
      letterSpacing: "-0.015em",
      color: LORE_EMAIL_COLORS.light.text,
      ...props.style,
    }}
  >
    {props.children}
  </Heading>
);
