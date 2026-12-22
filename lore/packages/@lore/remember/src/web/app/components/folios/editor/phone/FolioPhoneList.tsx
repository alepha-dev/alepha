import { formatReference } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useRouter } from "alepha/react/router";
import type { ReactElement } from "react";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import FolioTreeDirectoryIcon from "../tree/FolioTreeDirectoryIcon.tsx";
import { folioDirectoryEntries } from "./folioDirectoryEntries.ts";
import FolioPhoneRow from "./FolioPhoneRow.tsx";

export interface FolioPhoneListProps {
  projectSlug: string;
  /**
   * The project's root when absent.
   */
  directoryId?: string;
}

/**
 * What a directory holds, its own directories first, as in the tree.
 */
const FolioPhoneList = (props: FolioPhoneListProps): ReactElement => {
  const router = useRouter();
  const [folios] = useStore(userFoliosAtom);
  const [directories] = useStore(projectDirectoriesAtom);
  const entries = folioDirectoryEntries(directories, folios, props.directoryId);
  const root = router.path("projectFolios", {
    params: { projectSlug: props.projectSlug },
  });

  return (
    <ul>
      {entries.directories.map(({ directory, size }) => (
        <FolioPhoneRow
          key={directory.id}
          href={`${root}?dir=${directory.shortId}`}
          icon={<FolioTreeDirectoryIcon name={directory.name} isCollapsed />}
          label={directory.name}
        >
          {size}
        </FolioPhoneRow>
      ))}
      {entries.folios.map((folio) => (
        <FolioPhoneRow
          key={folio.id}
          href={router.path("projectFoliosFolio", {
            params: {
              projectSlug: props.projectSlug,
              shortId: folio.shortId,
            },
          })}
          icon={<FolioIcon kind={folioIconKind(folio)} className="size-4.5" />}
          label={folio.title}
        >
          {formatReference("folio", folio.shortId)}
        </FolioPhoneRow>
      ))}
    </ul>
  );
};

export default FolioPhoneList;
