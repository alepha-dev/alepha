import { useStore } from "alepha/react";
import { Link, useRouter } from "alepha/react/router";
import type { ReactElement, ReactNode } from "react";

import type { FolioTreeEntry } from "../../../../../../api/schemas/folioTreeEntrySchema.ts";
import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { directoryTrail } from "../header/folioPath.ts";

export interface FolioHomeRowProps {
  projectSlug: string;
  folio: FolioTreeEntry;
  icon: ReactNode;
  /**
   * What the row says at its end: who and when.
   */
  children?: ReactNode;
}

/**
 * One folio in a list of `/folios`: its icon, its name and where it is.
 */
const FolioHomeRow = (props: FolioHomeRowProps): ReactElement => {
  const router = useRouter();
  const [directories] = useStore(projectDirectoriesAtom);
  const place = directoryTrail(directories, props.folio.directoryId)
    .map((d) => d.name)
    .join("/");

  return (
    <li>
      <Link
        href={router.path("projectFoliosFolio", {
          params: {
            projectSlug: props.projectSlug,
            shortId: props.folio.shortId,
          },
        })}
        className="hover:bg-hover-weak -mx-2 flex h-8.5 items-center gap-2.5 rounded-md px-2 text-sm"
      >
        {props.icon}
        <span className="min-w-0 truncate font-medium">
          {props.folio.title}
        </span>
        <span className="text-muted-foreground min-w-0 flex-1 truncate">
          {place}
        </span>
        {props.children}
      </Link>
    </li>
  );
};

export default FolioHomeRow;
