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
import { useAction, useClient, useStore } from "alepha/react";
import { useForm, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { ProjectAgentAccountController } from "../../../../../api/controllers/ProjectAgentAccountController.ts";
import type { AgentAccountResource } from "../../../../../api/schemas/agentAccountResourceSchema.ts";
import { userProjectsAtom } from "../../../atoms/userProjectsAtom.ts";
import type { I18n } from "../../../services/I18n.ts";
import { useUserProjects } from "../../account/useUserProjects.ts";
import { hostMoveFormSchema } from "../../shared/hostMoveFormSchema.ts";

export interface ProjectSettingsAgentAccountLendDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  account: AgentAccountResource;
  /**
   * Called once the server took the loan.
   */
  onLent: () => void;
}

/**
 * Lends an agent account of this, its home, project to another (#Q4637):
 * a project picker over the reader's projects, this one and the ones it is
 * lent to already left out. A loan needs `agent_account:manage` in the
 * borrower too; the server is the one to refuse it.
 */
const ProjectSettingsAgentAccountLendDialog = (
  props: ProjectSettingsAgentAccountLendDialogProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<ProjectAgentAccountController>();
  useUserProjects();
  const [overview] = useStore(userProjectsAtom);
  const lentTo = new Set((props.account.lentTo ?? []).map((it) => it.id));
  const choices = (overview?.projects ?? []).filter(
    (project) => project.id !== props.projectId && !lentTo.has(project.id),
  );

  // The same one field as a host's Move: a project id, as a select's text.
  const form = useForm({
    schema: hostMoveFormSchema,
    initialValues: { projectId: "" },
    handler: () => undefined,
  });
  const values = useFormValues(form);
  const targetId = Number(values.projectId) || undefined;

  const lend = useAction<[], void>(
    {
      handler: async () => {
        if (targetId === undefined) return;
        await api.lendAgentAccount({
          params: { projectId: props.projectId, account: props.account.id },
          body: { projectId: targetId },
        });
        const title =
          choices.find((project) => project.id === targetId)?.title ?? "";
        toaster.success(tr("agentAccounts.toast.lent", { args: [title] }));
        props.onLent();
        props.onOpenChange(false);
      },
    },
    [api, targetId, props.projectId, props.account.id],
  );

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (lend.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        data-testid="agent-account-lend-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {tr("agentAccounts.lendDialog.title", {
              args: [props.account.name],
            })}
          </DialogTitle>
        </DialogHeader>
        {choices.length === 0 ? (
          <p className="text-muted-foreground text-sm">
            {tr("agentAccounts.lendDialog.none")}
          </p>
        ) : (
          <Control
            select
            input={form.input.projectId}
            label={tr("agentAccounts.lendDialog.project")}
            disabled={lend.loading}
            items={choices.map((project) => ({
              value: String(project.id),
              label: project.title,
            }))}
            inputProps={{ "data-testid": "agent-account-lend-project" }}
          />
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="outlined"
            disabled={lend.loading}
            onClick={() => props.onOpenChange(false)}
          >
            {tr("agentAccounts.cancel")}
          </Button>
          <Button
            type="button"
            disabled={targetId === undefined}
            loading={lend.loading}
            onClick={() => void lend.run()}
            data-testid="agent-account-lend-submit"
          >
            {tr("agentAccounts.lendDialog.submit")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectSettingsAgentAccountLendDialog;
