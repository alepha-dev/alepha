import { Button, SidebarTrigger, Skeleton, TimeAgo } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { Waypoints } from "lucide-react";
import type { ReactElement } from "react";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioIcon from "../../FolioIcon.tsx";
import { folioIconKind } from "../../folioIconKind.ts";
import FolioFirstRun from "../home/FolioFirstRun.tsx";
import FolioOpenField from "../home/FolioOpenField.tsx";
import { useFolioRecent } from "../home/useFolioRecent.ts";
import type { FolioTreeActions } from "../tree/FolioTree.tsx";
import FolioPhoneBar from "./FolioPhoneBar.tsx";
import FolioPhoneList from "./FolioPhoneList.tsx";
import FolioPhoneNewMenu from "./FolioPhoneNewMenu.tsx";
import FolioPhoneRow from "./FolioPhoneRow.tsx";

export interface FolioPhoneBrowseProps {
  projectId: number;
  projectSlug: string;
  /**
   * Absent for a reader who may not write.
   */
  actions?: FolioTreeActions;
}

/**
 * How many of the last changed folios a phone lists before the directories.
 */
const RECENT = 4;

/**
 * `/folios` on a phone (#Q5966): the field that opens or creates a folio,
 * the last ones changed, then the project's root. The graph has its own
 * screen.
 */
const FolioPhoneBrowse = (props: FolioPhoneBrowseProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const { actions, projectSlug } = props;
  const [folios] = useStore(userFoliosAtom);
  const [directories] = useStore(projectDirectoriesAtom);
  const { recent: written, loading } = useFolioRecent(props.projectId);
  const recent = written.slice(0, RECENT);
  // The rows to come hold their place, or the folders below drop by their
  // height once they are there (#Q6379). Every folio has a last change, so a
  // project with fewer than four of them has that many rows.
  const waiting = loading ? Math.min(RECENT, folios.length) : 0;
  const blank = folios.length === 0 && directories.length === 0;

  const folioParams = (shortId: number) => ({
    params: { projectSlug, shortId },
  });
  const root = router.path("projectFolios", { params: { projectSlug } });

  return (
    <div
      data-testid="folio-phone-browse"
      className="flex min-h-0 flex-1 flex-col"
    >
      <FolioPhoneBar
        leading={<SidebarTrigger className="size-10" />}
        actions={
          !blank && (
            <>
              <Button
                size="icon"
                variant="minimal"
                aria-label={tr("folios.graph.open")}
                href={`${root}?view=graph`}
                className="size-10"
              >
                <Waypoints className="size-4.5" />
              </Button>
              {actions && <FolioPhoneNewMenu actions={actions} />}
            </>
          )
        }
      >
        <h1 className="ps-1 text-[17px] font-semibold">
          {tr("folios.editor.tree.title")}
        </h1>
      </FolioPhoneBar>
      {blank ? (
        <FolioFirstRun actions={actions} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto pb-6">
          <div className="p-4 pb-3">
            <FolioOpenField
              className="shadow-none"
              onOpen={(folio) =>
                void router.push(
                  "projectFoliosFolio",
                  folioParams(folio.shortId),
                )
              }
              onCreate={
                actions &&
                ((target) =>
                  actions.createFolio(target.directoryId, target.title))
              }
            />
          </div>
          {recent.length + waiting > 0 && (
            <section
              data-testid="folio-phone-recent"
              aria-busy={loading}
              className="border-border mb-2 border-b pb-2"
            >
              <h2 className="text-muted-foreground px-4 py-1 text-[13px] font-semibold">
                {tr("folios.home.recent")}
              </h2>
              <ul>
                {Array.from({ length: waiting }, (_, row) => (
                  <li
                    key={row}
                    aria-hidden
                    className="flex h-12 items-center gap-3.5 px-4"
                  >
                    <Skeleton className="size-4.5" />
                    <Skeleton className="h-4 w-1/2" />
                  </li>
                ))}
                {recent.map(({ folio, write }) => (
                  <FolioPhoneRow
                    key={folio.id}
                    href={router.path(
                      "projectFoliosFolio",
                      folioParams(folio.shortId),
                    )}
                    icon={
                      <FolioIcon
                        kind={folioIconKind(folio)}
                        className="size-4.5"
                      />
                    }
                    label={folio.title}
                  >
                    <TimeAgo value={write.at} compact live />
                  </FolioPhoneRow>
                ))}
              </ul>
            </section>
          )}
          <FolioPhoneList projectSlug={projectSlug} />
        </div>
      )}
    </div>
  );
};

export default FolioPhoneBrowse;
