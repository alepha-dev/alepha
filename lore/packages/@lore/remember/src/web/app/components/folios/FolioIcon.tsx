import { cn } from "@alepha/ui";
import {
  CalendarDays,
  File,
  FileArchive,
  FileText,
  Image,
  Lock,
  type LucideIcon,
  FileType,
  Table2,
} from "lucide-react";
import type { ReactElement } from "react";

import type { FolioIconKind } from "./folioIconKind.ts";

export interface FolioIconProps {
  kind: FolioIconKind;
  className?: string;
}

const ICONS: Record<FolioIconKind, LucideIcon> = {
  text: FileText,
  table: Table2,
  calendar: CalendarDays,
  protected: Lock,
  image: Image,
  pdf: FileType,
  archive: FileArchive,
  file: File,
};

/**
 * A folio's icon, the same wherever one is listed: the tree, a directory,
 * the home page and the phone.
 */
const FolioIcon = (props: FolioIconProps): ReactElement => {
  const Icon = ICONS[props.kind];
  return (
    <Icon
      data-kind={props.kind}
      className={cn(
        "size-3.5 shrink-0 text-[var(--folio-tree-folio)]",
        props.className,
      )}
    />
  );
};

export default FolioIcon;
