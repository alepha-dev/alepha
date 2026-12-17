import { Text } from "@react-email/components";
import type { CSSProperties, ReactNode } from "react";

import { LORE_EMAIL_COLORS, LORE_EMAIL_FONTS } from "./loreEmailTheme.ts";

export interface LoreEmailTextProps {
  muted?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}

/**
 * Body paragraph inside a `LoreEmailLayout` card.
 */
export const LoreEmailText = (props: LoreEmailTextProps) => (
  <Text
    className={props.muted ? "lore-muted" : "lore-prose"}
    style={{
      margin: "0 0 12px",
      fontFamily: LORE_EMAIL_FONTS.sans,
      fontSize: props.muted ? "13px" : "14px",
      lineHeight: props.muted ? "20px" : "22px",
      color: props.muted
        ? LORE_EMAIL_COLORS.light.muted
        : LORE_EMAIL_COLORS.light.prose,
      ...props.style,
    }}
  >
    {props.children}
  </Text>
);
