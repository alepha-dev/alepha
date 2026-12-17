import { Link, Text } from "@react-email/components";
import { Fragment, type ReactNode } from "react";

import { LORE_EMAIL_COLORS, LORE_EMAIL_FONTS } from "./loreEmailTheme.ts";

export interface LoreEmailMetaLink {
  label: string;
  href: string;
}

export interface LoreEmailMetaProps {
  /**
   * Muted context sentence rendered above any links.
   */
  text?: ReactNode;
  /**
   * Muted footer links (e.g. `Manage notifications`, `Unsubscribe`), separated
   * by middots.
   */
  links?: LoreEmailMetaLink[];
}

/**
 * Muted footer or metadata block: one context line and optional muted action
 * links, holding no copy of its own.
 */
export const LoreEmailMeta = (props: LoreEmailMetaProps) => {
  const links = (props.links ?? []).filter((it) => it.href);
  return (
    <>
      {props.text ? (
        <Text
          className="lore-muted"
          style={{
            margin: links.length > 0 ? "0 0 6px" : "0",
            fontFamily: LORE_EMAIL_FONTS.sans,
            fontSize: "12px",
            lineHeight: "18px",
            color: LORE_EMAIL_COLORS.light.muted,
          }}
        >
          {props.text}
        </Text>
      ) : null}
      {links.length > 0 ? (
        <Text
          className="lore-muted"
          style={{
            margin: "0",
            fontFamily: LORE_EMAIL_FONTS.sans,
            fontSize: "12px",
            lineHeight: "18px",
            color: LORE_EMAIL_COLORS.light.muted,
          }}
        >
          {links.map((link, index) => (
            <Fragment key={`${link.href}:${link.label}`}>
              {index > 0 ? " · " : null}
              <Link
                href={link.href}
                className="lore-footer-link"
                style={{
                  color: LORE_EMAIL_COLORS.light.muted,
                  textDecorationLine: "underline",
                  textUnderlineOffset: "2px",
                }}
              >
                {link.label}
              </Link>
            </Fragment>
          ))}
        </Text>
      ) : null}
    </>
  );
};
