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
import { z } from "alepha";
import { useAction, useClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AccountController } from "../../../../../api/controllers/AccountController.ts";
import type { AccountResource } from "../../../../../api/schemas/accountResourceSchema.ts";
import { userProjectsAtom } from "../../../atoms/userProjectsAtom.ts";
import type { I18n } from "../../../services/I18n.ts";
import { useUserProjects } from "../../account/useUserProjects.ts";

export interface ProjectSettingsAccountLendDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  account: AccountResource;
  /**
   * `lend` lends it for some of its capabilities; `move` gives it another
   * home project.
   */
  mode: "lend" | "move";
  /**
   * Called once the server took the loan or the move.
   */
  onDone: () => void;
}

/**
 * Lends an account of this, its home, project to another, for all its
 * capabilities or a subset (#Q4961), or moves it there: a project picker
 * over the reader's projects, this one and the ones it is lent to already
 * left out. Both need rights in the other project too; the server is the
 * one to refuse.
 */
const ProjectSettingsAccountLendDialog = (
  props: ProjectSettingsAccountLendDialogProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<AccountController>();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const lentTo = new Set((props.account.lentTo ?? []).map((it) => it.id));
  const choices = (overview?.projects ?? []).filter(
    (project) =>
      project.id !== props.projectId &&
      (props.mode === "move" || !lentTo.has(project.id)),
  );

  const form = useForm({
    schema: z.object({
      projectId: z.string().max(20),
      capabilities: z.array(z.string()),
    }),
    initialValues: {
      projectId: "",
      capabilities: [...props.account.capabilities],
    },
    handler: () => undefined,
  });
  const values = useFormValues(form) as {
    projectId?: string;
    capabilities?: string[];
  };
  const targetId = Number(values.projectId) || undefined;
  const capabilities = values.capabilities ?? [];
  const title = choices.find((project) => project.id === targetId)?.title ?? "";

  const submit = useAction<[], void>(
    {
      handler: async () => {
        if (targetId === undefined) return;
        const params = {
          projectId: props.projectId,
          account: props.account.id,
        };
        if (props.mode === "move") {
          await api.moveAccount({ params, body: { projectId: targetId } });
          toaster.success(tr("accounts.toast.moved", { args: [title] }));
        } else {
          const subset =
            capabilities.length < props.account.capabilities.length;
          await api.lendAccount({
            params,
            body: {
              projectId: targetId,
              ...(subset ? { capabilities } : {}),
            },
          });
          toaster.success(tr("accounts.toast.lent", { args: [title] }));
        }
        props.onDone();
        props.onOpenChange(false);
      },
    },
    [api, targetId, capabilities, title, props.mode, props.projectId],
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (submit.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" data-testid="account-lend-dialog">
        <DialogHeader>
          <DialogTitle>
            {tr(
              props.mode === "move"
                ? "accounts.moveDialog.title"
                : "accounts.lendDialog.title",
              { args: [props.account.name] },
            )}
          </DialogTitle>
        </DialogHeader>
        {props.mode === "move" && (
          <p className="text-muted-foreground text-sm">
            {tr("accounts.moveDialog.description")}
          </p>
        )}
        {choices.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tr("accounts.lendDialog.none")}
          </p>
        ) : (
          <Control
            select
            input={form.input.projectId}
            label={tr("accounts.lendDialog.project")}
            disabled={submit.loading}
            items={choices.map((project) => ({
              value: String(project.id),
              label: project.title,
            }))}
            inputProps={{ "data-testid": "account-lend-project" }}
          />
        )}
        {props.mode === "lend" && props.account.capabilities.length > 1 && (
          <Control
            checkboxes
            input={form.input.capabilities}
            label={tr("accounts.lendDialog.capabilities")}
            disabled={submit.loading}
            items={props.account.capabilities.map((value) => ({
              value,
              label: tr(`accounts.capability.${value}` as never),
            }))}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            disabled={submit.loading}
            onClick={() => props.onOpenChange(false)}
          >
            {tr("accounts.cancel")}
          </Button>
          <Button
            type="button"
            disabled={
              targetId === undefined ||
              (props.mode === "lend" && capabilities.length === 0)
            }
            loading={submit.loading}
            onClick={() => void submit.run()}
            data-testid="account-lend-submit"
          >
            {tr(
              props.mode === "move"
                ? "accounts.moveDialog.submit"
                : "accounts.lendDialog.submit",
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectSettingsAccountLendDialog;
