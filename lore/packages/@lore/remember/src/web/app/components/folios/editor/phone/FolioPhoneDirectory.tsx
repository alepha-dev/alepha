import { CopyButton } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import type { ReactElement } from "react";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import { directoryTrail, folioPath } from "../header/folioPath.ts";
import type { FolioTreeActions } from "../tree/FolioTree.tsx";
import FolioPhoneBack from "./FolioPhoneBack.tsx";
import FolioPhoneBar from "./FolioPhoneBar.tsx";
import FolioPhoneList from "./FolioPhoneList.tsx";
import FolioPhoneNewMenu from "./FolioPhoneNewMenu.tsx";

export interface FolioPhoneDirectoryProps {
  projectSlug: string;
  /**
   * `?dir=<shortId>`: one that no longer exists shows the project's root.
   */
  directoryShortId: number;
  /**
   * Absent for a reader who may not write.
   */
  actions?: FolioTreeActions;
}

/**
 * One directory on a phone (#Q5966), with its path to copy.
 */
const FolioPhoneDirectory = (props: FolioPhoneDirectoryProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const [directories] = useStore(projectDirectoriesAtom);
  const [folios] = useStore(userFoliosAtom);
  const current = directories.find((d) => d.shortId === props.directoryShortId);
  const trail = directoryTrail(directories, current?.id);
  const parent = trail.at(-2);
  const root = router.path("projectFolios", {
    params: { projectSlug: props.projectSlug },
  });
  const empty =
    !!current &&
    !directories.some((d) => d.parentId === current.id) &&
    !folios.some((f) => f.directoryId === current.id);

  return (
    <div
      data-testid="folio-phone-directory"
      className="flex min-h-0 flex-1 flex-col"
    >
      <FolioPhoneBar
        leading={
          <FolioPhoneBack
            href={parent ? `${root}?dir=${parent.shortId}` : root}
          />
        }
        actions={
          <>
            <CopyButton
              value={folioPath(props.projectSlug, trail)}
              aria-label={tr("folios.path.copy")}
              title={tr("folios.path.copy")}
            />
            {props.actions && (
              <FolioPhoneNewMenu
                actions={props.actions}
                directoryId={current?.id}
              />
            )}
          </>
        }
      >
        <h1 className="min-w-0 truncate text-[17px] font-semibold">
          {current?.name ?? tr("folios.editor.tree.title")}
        </h1>
      </FolioPhoneBar>
      <div className="min-h-0 flex-1 overflow-y-auto py-1">
        <FolioPhoneList
          projectSlug={props.projectSlug}
          directoryId={current?.id}
        />
        {empty && (
          <p className="text-muted-foreground px-4 py-8 text-center text-sm">
            {tr("folios.editor.listing.empty")}
          </p>
        )}
      </div>
    </div>
  );
};

export default FolioPhoneDirectory;
