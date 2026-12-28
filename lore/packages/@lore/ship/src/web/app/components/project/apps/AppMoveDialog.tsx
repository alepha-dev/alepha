import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { userProjectsAtom, useUserProjects } from "@lore/core/web";
import { z } from "alepha";
import { useAction, useClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";

import type { AppController } from "../../../../../api/controllers/AppController.ts";
import { currentInstancesAtom } from "../../../atoms/currentInstancesAtom.ts";

export interface AppMoveDialogProps {
  projectId: number;
  app: string;
  onClose: () => void;
}

/**
 * Picks the project an app moves to, among the reader's own. Whether it may
 * go there (rights, the machine or account lent) is the server's to say, and
 * its refusal is toasted with what to do first.
 */
const AppMoveDialog = (props: AppMoveDialogProps) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const router = useRouter();
  const api = useClient<AppController>();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const [instances, setInstances] = useStore(currentInstancesAtom);
  const choices = (overview?.projects ?? []).filter(
    (project) => project.id !== props.projectId,
  );

  const form = useForm({
    schema: z.object({ projectId: z.string().max(20) }),
    initialValues: { projectId: "" },
    handler: () => undefined,
  });
  const values = useFormValues(form) as { projectId?: string };
  const target = choices.find(
    (project) => project.id === Number(values.projectId),
  );

  const submit = useAction<[], void>(
    {
      handler: async () => {
        if (!target) return;
        await api.moveApp({
          params: { projectId: props.projectId, app: props.app },
          body: { projectId: target.id },
        });
        setInstances((instances ?? []).filter((it) => it.app !== props.app));
        toaster.success(
          tr("app.settings.move.moved", { args: [target.title] }),
        );
        await router.push("projectApps", {
          params: { projectSlug: target.slug },
        });
      },
    },
    [api, target, instances, props.projectId, props.app, router, toaster, tr],
  );

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !submit.loading) props.onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="app-move-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr("app.settings.move.dialogTitle", { args: [props.app] })}
          </DialogTitle>
        </DialogHeader>
        <Control
          select
          input={form.input.projectId}
          label={tr("app.settings.move.project")}
          disabled={submit.loading || choices.length === 0}
          items={choices.map((project) => ({
            value: String(project.id),
            label: project.title,
          }))}
          inputProps={{ "data-testid": "app-move-project" }}
        />
        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            disabled={submit.loading}
            onClick={props.onClose}
          >
            {tr("app.settings.move.cancel")}
          </Button>
          <Button
            type="button"
            disabled={!target}
            loading={submit.loading}
            onClick={() => void submit.run()}
            data-testid="app-move-submit"
          >
            {tr("app.settings.move.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default AppMoveDialog;
