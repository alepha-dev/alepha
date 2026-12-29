import { Sheet, SheetContent, SheetHeader, SheetTitle } from "@alepha/ui";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Copy } from "lucide-react";
import { useState } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import QuestCreate from "./QuestCreate.tsx";
import QuestViewRailAction from "./QuestViewRailAction.tsx";

export interface QuestViewDuplicateButtonProps {
  quest: QuestResource;
}

const QuestViewDuplicateButton = (props: QuestViewDuplicateButtonProps) => {
  const [showDialog, setShowDialog] = useState(false);
  const client = useClient<QuestController>();
  const [project] = useStore(currentProjectAtom);
  const { tr } = useI18n();

  if (!project) return null;
  if (!client.createQuest.can()) return null;

  const duplicateQuestData = {
    title: `${props.quest.title} ${tr("quest.view.duplicate.suffix")}`,
    description: props.quest.description,
    area: props.quest.area,
    priority: props.quest.priority,
    objectives: props.quest.objectives.map((obj) => ({
      title: obj.title,
      completed: false,
    })),
  };

  return (
    <>
      {/* The labelled, left-aligned shape the metadata rail's action list
          wants. There used to be a bare-square `icon` variant here too, for a
          quest header that no longer carries one; nothing had passed it in a
          long time. */}
      <QuestViewRailAction
        icon={Copy}
        label={tr("quest.view.duplicate")}
        tooltip={tr("quest.view.duplicate.tooltip")}
        onClick={() => setShowDialog(true)}
      />

      <Sheet open={showDialog} onOpenChange={setShowDialog}>
        <SheetContent
          side="right"
          className="w-full overflow-y-auto data-[side=right]:sm:max-w-[50vw]"
        >
          <SheetHeader>
            <SheetTitle>{tr("quest.view.duplicate.title")}</SheetTitle>
          </SheetHeader>
          <div className="p-4">
            <QuestCreate
              project={project}
              quest={duplicateQuestData as QuestResource}
              onSubmit={() => setShowDialog(false)}
            />
          </div>
        </SheetContent>
      </Sheet>
    </>
  );
};

export default QuestViewDuplicateButton;
