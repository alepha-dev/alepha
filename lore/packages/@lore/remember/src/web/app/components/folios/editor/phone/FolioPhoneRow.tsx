import { Link } from "alepha/react/router";
import type { ReactElement, ReactNode } from "react";

export interface FolioPhoneRowProps {
  href: string;
  icon: ReactNode;
  label: string;
  /**
   * What the row says at its end: a number, a time.
   */
  children?: ReactNode;
}

/**
 * One line of a phone's lists, tall enough for a thumb.
 */
const FolioPhoneRow = (props: FolioPhoneRowProps): ReactElement => (
  <li>
    <Link
      href={props.href}
      className="active:bg-hover flex h-12 items-center gap-3.5 px-4 text-base"
    >
      {props.icon}
      <span className="min-w-0 flex-1 truncate">{props.label}</span>
      <span className="text-muted-foreground flex-none text-sm tabular-nums">
        {props.children}
      </span>
    </Link>
  </li>
);

export default FolioPhoneRow;
