import { Dialog, DialogContent } from "@alepha/ui";
import { useClient, useQuery } from "alepha/react";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import BotDialogCreateForm from "./BotDialogCreateForm.tsx";
import BotDialogEditForm from "./BotDialogEditForm.tsx";

export interface BotDialogProps {
  projectId: number;
  /**
   * The agent to edit; absent creates one.
   */
  agentId?: string;
  /**
   * Every tool name an agent may declare, from the agent list.
   */
  tools: string[];
  onClose: () => void;
  onSaved: () => void;
}

/**
 * Create or edit a bot (#E170, #Q4199, #Q4891), in a dialog over the
 * settings list. The forms are built from the create and update actions,
 * so a handle or engine field the server refuses lands under its field.
 *
 * Editing reads the agent first: the list leaves the pre-prompt out.
 */
const BotDialog = (props: BotDialogProps) => {
  const api = useClient<BotController>();
  const { data: agent } = useQuery(
    {
      key: ["bot", props.projectId, props.agentId],
      enabled: !!props.agentId,
      handler: () =>
        api.getBot({
          params: { projectId: props.projectId, botId: props.agentId! },
        }),
    },
    [api, props.projectId, props.agentId],
  );

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      {/* A flex column whose body alone scrolls, so the title and the
          footer's Save stay in view however long the playbook (#Q4238). */}
      <DialogContent
        className="flex flex-col overflow-hidden sm:max-w-2xl"
        data-testid="bot-dialog"
      >
        {!props.agentId ? (
          <BotDialogCreateForm {...props} />
        ) : agent ? (
          <BotDialogEditForm {...props} agent={agent} />
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

export default BotDialog;
