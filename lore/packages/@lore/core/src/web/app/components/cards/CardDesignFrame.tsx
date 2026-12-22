import { cn } from "@alepha/ui";
import { type CSSProperties, useMemo } from "react";

import { CardDesignDocument } from "./CardDesignDocument.ts";
import { useCardDesignTheme } from "./useCardDesignTheme.ts";

export interface CardDesignFrameProps {
  title: string;
  html: string;
  className?: string;
  style?: CSSProperties;
}

/**
 * A mockup's page in its frame (#Q5989).
 *
 * ⚠️ `sandbox` is empty and stays empty: a bot wrote this page, from what it
 * read. A token added here (`allow-scripts`, `allow-same-origin`) would run
 * it.
 */
const CardDesignFrame = (props: CardDesignFrameProps) => {
  const theme = useCardDesignTheme();
  const page = useMemo(
    () =>
      theme ? CardDesignDocument.of({ html: props.html, ...theme }) : undefined,
    [props.html, theme],
  );
  return (
    <iframe
      data-testid="card-design-frame"
      title={props.title}
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={page}
      className={cn("bg-background block w-full border-0", props.className)}
      style={props.style}
    />
  );
};

export default CardDesignFrame;
