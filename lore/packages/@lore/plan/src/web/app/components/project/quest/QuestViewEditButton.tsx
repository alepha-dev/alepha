import {
  Button,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from "@alepha/ui";
import { currentProjectAtom, type I18n } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Pencil } from "lucide-react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import QuestCreate from "./QuestCreate.tsx";

export interface QuestViewEditButtonProps {
  quest: QuestResource;
  onUpdate: (quest: QuestResource) => void;
  showDialog?: boolean;
  setShowDialog?: (show: boolean) => void;
}

const QuestViewEditButton = (props: QuestViewEditButtonProps) => {
  const showDialog = props.showDialog ?? false;
  const setShowDialog = props.setShowDialog ?? (() => {});

  const client = useClient<QuestController>();
  const { tr } = useI18n<I18n, "en">();
  const [project] = useStore(currentProjectAtom);

  if (!project) return null;
  if (!client.updateQuestById.can()) return null;

  return (
    <>
      {/* The labelled row of the rail's action list, first above
          Duplicate (#Q5173). It was a borderless pen in the quest header,
          beside Accept; editing a quest is not the same kind of act as
          taking one, and the rail holds the other verbs on the quest. */}
      <Button
        type="button"
        variant="minimal"
        className="[&_svg]:text-muted-foreground justify-start gap-3"
        data-testid="quest-edit"
        onClick={() => setShowDialog(true)}
      >
        <Pencil className="size-4" />
        {tr("quest.view.edit")}
      </Button>

      <Sheet open={showDialog} onOpenChange={setShowDialog}>
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-[50vw]"
        >
          <SheetHeader className="shrink-0">
            <SheetTitle>{tr("quest.create.update")}</SheetTitle>
          </SheetHeader>
          <QuestCreate
            project={project}
            quest={props.quest}
            onSubmit={(quest) => {
              setShowDialog(false);
              props.onUpdate(quest);
            }}
          />
        </SheetContent>
      </Sheet>
    </>
  );
};

export default QuestViewEditButton;
