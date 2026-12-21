import { cn } from "@alepha/ui";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import { Waypoints } from "lucide-react";
import type { ReactElement } from "react";

export interface FolioTreeGraphRowProps {
  projectSlug: string;
  selected: boolean;
}

/**
 * The tree's first row (#Q5963): `/folios` itself, the project's graph.
 */
const FolioTreeGraphRow = (props: FolioTreeGraphRowProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();

  return (
    <Link
      href={router.path("projectFolios", {
        params: { projectSlug: props.projectSlug },
      })}
      aria-current={props.selected ? "page" : undefined}
      data-slot="folio-tree-graph"
      className={cn(
        "hover:bg-hover-weak mx-1.5 mb-1 flex h-7 flex-none items-center gap-2 rounded-md px-2 text-[13px] font-medium",
        props.selected && "bg-hover hover:bg-hover",
      )}
    >
      <Waypoints className="size-4 flex-none" />
      {tr("folios.graph.open")}
    </Link>
  );
};

export default FolioTreeGraphRow;
