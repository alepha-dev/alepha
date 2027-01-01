import { cn, textLinkUnderlineClassName } from "@alepha/ui/view";
import { isWebAddress, useOpenLink } from "@lore/core/view";
import type { ReactNode } from "react";

export interface JobCardReplyLinkProps {
  href?: string;
  children?: ReactNode;
}

/**
 * A link of the agent's reply: opened by the host, or its address as text
 * when the host would not. Anything but a full web address is its words
 * alone.
 */
const JobCardReplyLink = (props: JobCardReplyLinkProps) => {
  const { href } = props;
  const link = useOpenLink();
  if (!isWebAddress(href)) {
    return <span>{props.children}</span>;
  }
  return (
    <>
      <button
        type="button"
        role="link"
        title={href}
        className={cn("cursor-pointer text-start", textLinkUnderlineClassName)}
        onClick={() => link.open(href)}
      >
        {props.children}
      </button>
      {link.refused && (
        <>
          {" "}
          <span className="text-muted-foreground break-all select-all">
            {link.refused}
          </span>
        </>
      )}
    </>
  );
};

export default JobCardReplyLink;
