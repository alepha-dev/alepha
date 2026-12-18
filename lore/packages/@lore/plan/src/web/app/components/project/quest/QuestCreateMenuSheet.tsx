import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@alepha/ui";
import type { ProjectCreateDialogProps } from "@lore/core/web";
import { useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouterState } from "alepha/react/router";

import { kanbanReloadAtom } from "../../../atoms/kanbanReloadAtom.ts";
import { questsViewAtom } from "../../../atoms/questsViewAtom.ts";
import QuestCreate from "./QuestCreate.tsx";

/**
 * New quest, from the header's "+" menu (registered by `WorkShell`, #E75,
 * #Q2624).
 */
export type QuestCreateMenuSheetProps = ProjectCreateDialogProps;

const QuestCreateMenuSheet = (props: QuestCreateMenuSheetProps) => {
  const { tr } = useI18n();
  const [reloadKey, setReloadKey] = useStore(kanbanReloadAtom);
  const routerState = useRouterState();
  // The board is a view of `/quests`, chosen by `questsViewAtom`.
  const [{ view }] = useStore(questsViewAtom);
  const onKanban = routerState.name === "projectQuests" && view === "board";

  return (
    <Sheet open={props.open} onOpenChange={props.onOpenChange}>
      <SheetContent
        side="right"
        className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-[50vw]"
      >
        <SheetHeader className="shrink-0">
          <SheetTitle>{tr("project.menu.create-quest")}</SheetTitle>
        </SheetHeader>
        <QuestCreate
          project={props.project}
          onSubmit={() => props.onOpenChange(false)}
          onCreated={
            onKanban
              ? () => {
                  props.onOpenChange(false);
                  setReloadKey({ key: (reloadKey?.key ?? 0) + 1 });
                }
              : undefined
          }
        />
      </SheetContent>
    </Sheet>
  );
};

export default QuestCreateMenuSheet;
