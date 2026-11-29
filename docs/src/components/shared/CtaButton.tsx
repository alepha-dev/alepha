import { Button } from "@alepha/ui";
import type { ReactNode } from "react";

export type CtaTone = "brand" | "framework" | "lore" | "bay" | "ghost";

export interface CtaButtonProps {
  href: string;
  tone: CtaTone;
  children: ReactNode;
}

/**
 * A call to action on a marketing page: the apps' `Button` as a link, large,
 * filled with a product's colour or outlined. The colour is the button's own
 * `--primary`, set by the `cta-<tone>` class, so hover and focus follow it.
 */
const CtaButton = (props: CtaButtonProps) => {
  const external = /^https?:/.test(props.href);
  const ghost = props.tone === "ghost";
  return (
    <Button
      href={props.href}
      target={external ? "_blank" : undefined}
      size="lg"
      variant={ghost ? "outlined" : "solid"}
      intent={ghost ? "none" : "primary"}
      className={`cta-button cta-${props.tone}`}
    >
      {props.children}
    </Button>
  );
};

export default CtaButton;
