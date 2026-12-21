import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { jobRepositoryOf } from "@lore/core/schemas";
import { currentProjectAtom } from "@lore/core/web";
import { useClient, useStore } from "alepha/react";
import { useActionForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { AtSign } from "lucide-react";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import {
  type BotResource,
  botBodySchema,
} from "../../../../api/schemas/botResourceSchema.ts";
import { BotSprites } from "../../../../schemas/BotSprites.ts";
import BotSpritePicker from "./BotSpritePicker.tsx";

export interface BotCreateDialogProps {
  projectId: number;
  onClose: () => void;
  /**
   * The bot was created: its page opens, to configure the rest.
   */
  onCreated: (bot: BotResource) => void;
}

/**
 * New bot (#Q5863): only what a bot is known by, its sprite and its name.
 * Everything else (persona, tools, engine) is configured on the bot's page,
 * which opens once it is created; until then it runs on the project's
 * defaults. The form is built from the create action, so a name the server
 * refuses (a built-in's handle, one taken) lands under its field.
 */
const BotCreateDialog = (props: BotCreateDialogProps) => {
  const { tr } = useI18n();
  const api = useClient<BotController>();
  const [project] = useStore(currentProjectAtom);
  const hasRepo =
    jobRepositoryOf(project?.repositoryUrl, {
      provider: project?.repositoryProvider,
    }) !== undefined;
  const form = useActionForm(api.createBot, {
    id: "bot-create",
    schema: botBodySchema,
    params: { projectId: props.projectId },
    initialValues: {
      name: "",
      prePrompt: "",
      host: null,
      agentAccount: null,
      model: null,
      source: hasRepo ? "read" : "none",
      tools: [],
    },
    onSuccess: (bot) => props.onCreated(bot as BotResource),
  });
  const { loading } = useFormState(form, ["loading"]);
  const values = useFormValues(form as never) as Record<string, unknown>;
  const name = typeof values.name === "string" ? values.name.trim() : "";

  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="bot-create-dialog">
        <form
          className="flex flex-col gap-4"
          data-testid="bot-create-form"
          onSubmit={(event) => {
            event.preventDefault();
            void form.submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{tr("chat.bots.form.createTitle")}</DialogTitle>
          </DialogHeader>
          <div data-testid="bot-sprite-field">
            <BotSpritePicker
              input={form.input.sprite}
              label={tr("chat.bots.form.sprite")}
              fallback={
                name ? BotSprites.fromSeed(name.toLowerCase()) : undefined
              }
            />
          </div>
          <div data-testid="bot-name">
            <Control
              input={form.input.name}
              label={tr("chat.bots.form.name")}
              description={tr("chat.bots.form.nameHint")}
              icon={AtSign}
            />
          </div>
          <p className="text-muted-foreground text-xs">
            {tr("chat.bots.create.next")}
          </p>
          <DialogFooter className="mt-0">
            <Button type="button" variant="outlined" onClick={props.onClose}>
              {tr("chat.bots.form.cancel")}
            </Button>
            <Button type="submit" loading={loading} data-testid="bot-save">
              {tr("chat.bots.create.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default BotCreateDialog;
