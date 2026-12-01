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
import { Copy } from "lucide-react";

import type { ProjectAgentAccountController } from "../../../../../api/controllers/ProjectAgentAccountController.ts";
import type { I18n } from "../../../services/I18n.ts";

export interface ProjectSettingsAgentAccountAddDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  /**
   * Called once the server took the account.
   */
  onAdded: () => void;
}

/**
 * Adds an agent account (#Q4637): its name, its kind (a Claude subscription
 * token, an Anthropic API key, or a GitHub token for Copilot, #Q4648), and
 * the secret in a password field, sent once and never shown again (no read answers it).
 *
 * ⚠️ The secret field is `password` with `autoComplete="off"`, as a host's
 * Cloudflare token is: a password manager offering to save a subscription
 * token under Lore is the leak. The page mounts this dialog only while it is
 * open, so the typed secret goes with it when it closes.
 *
 * Under the form, the CLI line that adds the same account without pasting
 * the secret into a browser: `lore agent account add` reads it hidden.
 */
const ProjectSettingsAgentAccountAddDialog = (
  props: ProjectSettingsAgentAccountAddDialogProps,
) => {
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const api = useClient<ProjectAgentAccountController>();

  const form = useForm({
    schema: z.object({
      name: z.string().trim().min(1).max(64),
      kind: z.enum(["subscription", "api_key", "github_token"]),
      // No `max` here: a `maxLength` past 256 makes `Control` a textarea,
      // which would show the secret. The server caps it at 4096.
      secret: z.string().trim().min(16),
    }),
    initialValues: { name: "", kind: "subscription", secret: "" },
    handler: async (values) => {
      await api.createAgentAccount({
        params: { projectId: props.projectId },
        body: {
          name: values.name.trim(),
          kind: values.kind,
          secret: values.secret.trim(),
        },
      });
      toaster.success(tr("agentAccounts.toast.added"));
      props.onAdded();
      props.onOpenChange(false);
    },
  });
  const state = useFormState(form);
  const values = useFormValues(form) as {
    name?: string;
    kind?: "subscription" | "api_key" | "github_token";
    secret?: string;
  };
  const kind = values.kind ?? "subscription";
  const name = values.name?.trim() || "<name>";
  // The CLI flag that adds each kind (#Q4648).
  const flag =
    kind === "subscription"
      ? "--claude"
      : kind === "github_token"
        ? "--copilot"
        : "--api-key";
  const command = `lore agent account add "${name}" ${flag}`;
  const ready =
    (values.name?.trim().length ?? 0) > 0 &&
    (values.secret?.trim().length ?? 0) >= 16;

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
        data-testid="agent-account-add-dialog"
      >
        <DialogHeader>
          <DialogTitle>{tr("agentAccounts.addDialog.title")}</DialogTitle>
        </DialogHeader>
        <form {...form.props} className="flex flex-col gap-4">
          <Control
            input={form.input.name}
            label={tr("agentAccounts.table.name")}
            disabled={state.loading}
            inputProps={{ "data-testid": "agent-account-add-name" }}
          />
          <Control
            segmented
            input={form.input.kind}
            label={tr("agentAccounts.table.kind")}
            disabled={state.loading}
            items={[
              {
                value: "subscription",
                label: tr("agentAccounts.kind.subscription"),
              },
              { value: "api_key", label: tr("agentAccounts.kind.api_key") },
              {
                value: "github_token",
                label: tr("agentAccounts.kind.github_token"),
              },
            ]}
          />
          <Control
            input={form.input.secret}
            password
            autoComplete="off"
            label={
              kind === "subscription"
                ? tr("agentAccounts.addDialog.secret.subscription")
                : kind === "github_token"
                  ? tr("agentAccounts.addDialog.secret.github_token")
                  : tr("agentAccounts.kind.api_key")
            }
            description={
              kind === "subscription"
                ? tr("agentAccounts.addDialog.hint.subscription")
                : kind === "github_token"
                  ? tr("agentAccounts.addDialog.hint.github_token")
                  : tr("agentAccounts.addDialog.hint.api_key")
            }
            disabled={state.loading}
            inputProps={{ "data-testid": "agent-account-add-secret" }}
          />
          <div className="flex flex-col gap-1.5">
            <span className="text-muted-foreground text-xs">
              {tr("agentAccounts.addDialog.cli")}
            </span>
            <div className="bg-background flex items-center gap-2 rounded-md border px-3 py-2">
              <code
                className="min-w-0 flex-1 truncate font-mono text-xs"
                data-testid="agent-account-add-command"
              >
                {command}
              </code>
              <Button
                type="button"
                variant="minimal"
                intent="none"
                size="icon-sm"
                aria-label={tr("agentAccounts.addDialog.copy")}
                title={tr("agentAccounts.addDialog.copy")}
                onClick={async () => {
                  // Toasted once the write resolved: `writeText` rejects
                  // on an insecure context.
                  try {
                    await navigator.clipboard.writeText(command);
                    toaster.success(tr("agentAccounts.addDialog.copied"));
                  } catch (error) {
                    toaster.error(
                      error instanceof Error ? error.message : String(error),
                    );
                  }
                }}
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outlined"
              disabled={state.loading}
              onClick={() => props.onOpenChange(false)}
            >
              {tr("agentAccounts.cancel")}
            </Button>
            <Button
              type="submit"
              disabled={!ready}
              loading={state.loading}
              data-testid="agent-account-add-submit"
            >
              {tr("agentAccounts.addDialog.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default ProjectSettingsAgentAccountAddDialog;
