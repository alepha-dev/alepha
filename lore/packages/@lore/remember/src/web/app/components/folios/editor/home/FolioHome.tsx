import { Button } from "@alepha/ui";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { PanelLeftOpen } from "lucide-react";
import type { ReactElement } from "react";

import { projectDirectoriesAtom } from "../../../../atoms/projectDirectoriesAtom.ts";
import { userFoliosAtom } from "../../../../atoms/userFoliosAtom.ts";
import FolioGraph from "../graph/FolioGraph.tsx";
import type { FolioActionState } from "../header/folioMenuModel.ts";
import FolioMoreMenu from "../header/FolioMoreMenu.tsx";
import type { FolioTreeActions } from "../tree/FolioTree.tsx";
import type { FolioActionHandlers } from "../useFolioActions.ts";
import FolioFirstRun from "./FolioFirstRun.tsx";
import FolioOpenField from "./FolioOpenField.tsx";
import FolioPinnedList from "./FolioPinnedList.tsx";
import FolioRecent from "./FolioRecent.tsx";

export interface FolioHomeProps {
  projectId: number;
  projectSlug: string;
  handlers: FolioActionHandlers;
  state: FolioActionState;
  treeOpen: boolean;
  onToggleTree: () => void;
  /**
   * Absent for a reader who may not write.
   */
  actions?: FolioTreeActions;
}

/**
 * `/folios` (#Q5964): the project's graph under one field that opens or
 * creates a folio, then what changed lately and what agents always read.
 * A project without a folio gets its first run instead.
 */
const FolioHome = (props: FolioHomeProps): ReactElement => {
  const { tr } = useI18n();
  const router = useRouter();
  const { actions } = props;
  const [folios] = useStore(userFoliosAtom);
  const [directories] = useStore(projectDirectoriesAtom);
  const blank = folios.length === 0 && directories.length === 0;

  // No header row: what it would hold floats over the page instead.
  const controls = (
    <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start gap-2 p-3 *:pointer-events-auto">
      <div className="w-7 flex-none">
        {!props.treeOpen && (
          <Button
            type="button"
            size="icon-sm"
            variant="minimal"
            onClick={props.onToggleTree}
            aria-label={tr("folios.editor.tree.expand")}
            title={tr("folios.editor.tree.expand")}
          >
            <PanelLeftOpen className="size-3.5" />
          </Button>
        )}
      </div>
      <div className="pointer-events-none! flex min-w-0 flex-1 justify-center">
        {!blank && (
          <FolioOpenField
            className="pointer-events-auto max-w-[520px]"
            onOpen={(folio) =>
              void router.push("projectFoliosFolio", {
                params: {
                  projectSlug: props.projectSlug,
                  shortId: folio.shortId,
                },
              })
            }
            onCreate={
              actions &&
              ((target) =>
                actions.createFolio(target.directoryId, target.title))
            }
          />
        )}
      </div>
      <FolioMoreMenu handlers={props.handlers} state={props.state} />
    </div>
  );

  return (
    <div
      data-testid="folio-home"
      className="relative flex min-h-0 flex-1 flex-col"
    >
      {controls}
      {blank ? (
        <FolioFirstRun actions={actions} />
      ) : (
        <>
          <div className="min-h-64 flex-1">
            <FolioGraph insetTop={64} />
          </div>
          <div className="bg-card grid max-h-1/2 flex-none grid-cols-1 overflow-y-auto border-t md:grid-cols-[minmax(0,1fr)_minmax(0,21rem)]">
            <div className="px-6 py-4">
              <FolioRecent
                projectId={props.projectId}
                projectSlug={props.projectSlug}
              />
            </div>
            <div className="border-t px-6 py-4 md:border-t-0 md:border-l">
              <FolioPinnedList projectSlug={props.projectSlug} />
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default FolioHome;
