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
import { useClient } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";

import type { AccountController } from "../../../../../api/controllers/AccountController.ts";
import type { AccountResource } from "../../../../../api/schemas/accountResourceSchema.ts";
import type { I18n } from "../../../services/I18n.ts";

export interface ProjectSettingsAccountRotateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  account: AccountResource;
  /**
   * Called once the server took the new secret.
   */
  onRotated: () => void;
}

/**
 * Replaces an account's secret (#Q4961): the new one in a password field,
 * sent once, then verified by the server, which answers the account's new
 * status. The old secret stops working in Lore at once; revoking it at the
 * provider is the member's. `lore account rotate` does the same from a
 * terminal, without pasting it into a browser.
 */
const ProjectSettingsAccountRotateDialog = (
  props: ProjectSettingsAccountRotateDialogProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<AccountController>();

  const form = useForm({
    schema: z.object({
      // No `max`: past 256 `Control` becomes a textarea and shows it.
      secret: z.string().trim().min(16),
    }),
    initialValues: { secret: "" },
    handler: async (values) => {
      const rotated = await api.rotateAccount({
        params: { projectId: props.projectId, account: props.account.id },
        body: { secret: values.secret.trim() },
      });
      toaster.success(
        tr("accounts.toast.rotated", {
          args: [
            rotated.name,
            tr(`accounts.status.${rotated.status}` as never),
          ],
        }),
      );
      props.onRotated();
      props.onOpenChange(false);
    },
  });
  const state = useFormState(form);
  const values = useFormValues(form) as { secret?: string };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(next) => {
        if (state.loading) return;
        props.onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-lg"
        data-testid="account-rotate-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {tr("accounts.rotateDialog.title", { args: [props.account.name] })}
          </DialogTitle>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <Control
            input={form.input.secret}
            password
            autoComplete="off"
            label={tr("accounts.rotateDialog.secret")}
            description={tr("accounts.rotateDialog.hint")}
            disabled={state.loading}
            inputProps={{ "data-testid": "account-rotate-secret" }}
          />
          <code className="text-muted-foreground font-mono text-xs">
            {`lore account rotate "${props.account.name}"`}
          </code>
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={state.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("accounts.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={(values.secret?.trim().length ?? 0) < 16}
              loading={state.loading}
              data-testid="account-rotate-submit"
            >
              {tr("accounts.rotateDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectSettingsAccountRotateDialog;
