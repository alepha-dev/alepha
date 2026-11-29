import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import type { PromptResource } from "@lore/core/schemas";
import type { I18n } from "@lore/core/web";
import { useI18n } from "alepha/react/i18n";

import PromptTriggerForm from "./PromptTriggerForm.tsx";

export interface PromptTriggerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  prompt: PromptResource;
  /**
   * The row the server answered, which the page draws in place (#Q4301):
   * the server checks a trigger before taking it, so the dialog waits for
   * its answer and stays open on a refusal.
   */
  onSaved: (row: PromptResource) => void;
}

/**
 * A prompt's trigger from the Settings > Prompts list (#Q4280): the form
 * the prompt page's Settings tab shows in place (#Q4581), in a dialog.
 */
const PromptTriggerDialog = (props: PromptTriggerDialogProps) => {
  const { tr } = useI18n<I18n, "en">();

  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="prompt-trigger">
        <DialogHeader>
          <DialogTitle>
            {tr("prompts.trigger.title", { args: [props.prompt.title] })}
          </DialogTitle>
          <DialogDescription>
            {tr("prompts.trigger.description")}
          </DialogDescription>
        </DialogHeader>
        <PromptTriggerForm
          projectId={props.projectId}
          prompt={props.prompt}
          onSaved={(row) => {
            props.onSaved(row);
            props.onOpenChange(false);
          }}
          onCancel={() => props.onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  );
};

export default PromptTriggerDialog;
