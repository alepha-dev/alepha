import {
  Button,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  useClipboard,
  useToast,
} from "@alepha/ui";
import { Control } from "@alepha/ui/form";
import { z } from "alepha";
import { useClient, useQuery } from "alepha/react";
import { useForm, useFormState, useFormValues } from "alepha/react/form";
import { useI18n } from "alepha/react/i18n";
import { Copy } from "lucide-react";
import { useState } from "react";

import type { AccountController } from "../../../../../api/controllers/AccountController.ts";
import type { CodeRepositoryController } from "../../../../../api/controllers/CodeRepositoryController.ts";
import type { CodeConnectResult } from "../../../../../api/schemas/codeConnectResultSchema.ts";
import ProjectSettingsAccountAddDialog from "./ProjectSettingsAccountAddDialog.tsx";

export interface ProjectSettingsRepositoryConnectDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: number;
  /**
   * Whether this project can connect its own Lore-hosted git repositories
   * without an external code account (#Q5378).
   */
  loreAvailable?: boolean;
  /**
   * Called once the repository is connected.
   */
  onConnected: () => void;
}

const LORE_SOURCE = "__lore__";

/**
 * Connects the project's repository through a code account it holds, its
 * own or lent (#Q4972, epic #E208): pick the account, then a repository it
 * can push to. On GitLab Lore writes its webhook; when the account's token
 * may not, the dialog stays open on the webhook's address and secret, shown
 * this once since Lore keeps only the secret's hash.
 *
 * A project that holds no code account is offered to add one here, GitHub
 * first (#Q5298): this dialog is the only way a repository is connected.
 */
const ProjectSettingsRepositoryConnectDialog = (
  props: ProjectSettingsRepositoryConnectDialogProps,
) => {
  const { tr } = useI18n();
  const toaster = useToast();
  const accountsApi = useClient<AccountController>();
  const code = useClient<CodeRepositoryController>();
  const [manual, setManual] = useState<CodeConnectResult["webhook"]>();
  const [adding, setAdding] = useState(false);

  const accounts = useQuery(
    {
      key: ["project-code-accounts", props.projectId],
      handler: () =>
        accountsApi.listAccounts({
          params: { projectId: props.projectId },
          query: { capability: "code" },
        }),
    },
    [accountsApi, props.projectId],
  );
  const usable = (accounts.data?.items ?? []).filter(
    (it) => it.status !== "revoked" && it.status !== "invalid",
  );

  const form = useForm({
    schema: z.object({
      account: z.string().min(1).max(64),
      repo: z.string().min(1).max(1000),
    }),
    initialValues: { account: "", repo: "" },
    onChange: (key) => {
      if (key === "account") form.input.repo.set("");
    },
    handler: async (values) => {
      const id = /^\d+$/.test(values.repo) ? Number(values.repo) : undefined;
      const isLore = values.account === LORE_SOURCE;
      const result = await code.connectCodeRepository({
        params: { projectId: props.projectId },
        body: {
          ...(isLore ? { provider: "lore" } : { account: values.account }),
          ...(id !== undefined
            ? { repositoryId: id }
            : { fullPath: values.repo }),
        },
      });
      toaster.success(
        tr("project.repository.connected", {
          args: [result.connection.fullPath],
        }),
      );
      props.onConnected();
      if (result.webhook && !result.webhook.installed) {
        setManual(result.webhook);
        return;
      }
      props.onOpenChange(false);
    },
  });
  const state = useFormState(form);
  const values = useFormValues(form) as { account?: string; repo?: string };

  const repositories = useQuery(
    {
      key: ["project-code-repositories", props.projectId, values.account],
      handler: () =>
        code.listCodeRepositories({
          params: { projectId: props.projectId },
          query:
            values.account === LORE_SOURCE
              ? { provider: "lore" }
              : { account: values.account! },
        }),
      enabled: Boolean(values.account),
    },
    [code, props.projectId, values.account],
  );

  const sourceItems = [
    ...(props.loreAvailable
      ? [{ value: LORE_SOURCE, label: tr("accounts.provider.lore") }]
      : []),
    ...usable.map((it) => ({
      value: it.name,
      label: `${it.name} (${tr(`accounts.provider.${it.provider}` as never)})`,
    })),
  ];

  const { copy } = useClipboard({
    copiedMessage: tr("accounts.addDialog.copied"),
    errorMessage: true,
  });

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
        data-testid="repository-connect-dialog"
      >
        <DialogHeader>
          <DialogTitle>
            {tr("project.repository.connectDialog.title")}
          </DialogTitle>
        </DialogHeader>
        {manual ? (
          <div
            className="flex flex-col gap-3 text-sm"
            data-testid="repository-connect-webhook"
          >
            <p>{tr("project.repository.webhook.manual")}</p>
            {[
              {
                label: tr("project.repository.webhook.url"),
                value: manual.url,
              },
              {
                label: tr("project.repository.webhook.secret"),
                value: manual.secret ?? "",
              },
            ].map((row) => (
              <div key={row.label} className="flex flex-col gap-1.5">
                <span className="text-muted-foreground text-xs">
                  {row.label}
                </span>
                <div className="bg-background flex items-center gap-2 rounded-md border px-3 py-2">
                  <code className="min-w-0 flex-1 truncate font-mono text-xs">
                    {row.value}
                  </code>
                  <Button
                    type="button"
                    variant="minimal"
                    intent="none"
                    size="icon-sm"
                    aria-label={row.label}
                    title={row.label}
                    onClick={() => copy(row.value)}
                  >
                    <Copy className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
            <DialogFooter>
              <Button type="button" onClick={() => props.onOpenChange(false)}>
                {tr("project.repository.webhook.done")}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <form {...form.props} className="flex flex-col gap-4">
            {accounts.data && sourceItems.length === 0 ? (
              <div
                className="flex flex-col items-start gap-3 text-sm"
                data-testid="repository-connect-no-account"
              >
                <p className="text-muted-foreground">
                  {tr("project.repository.connectDialog.noAccount")}
                </p>
                <Button
                  type="button"
                  variant="outlined"
                  onClick={() => setAdding(true)}
                  data-testid="repository-connect-add-account"
                >
                  {tr("project.repository.connectDialog.addAccount")}
                </Button>
              </div>
            ) : (
              <Control
                select
                input={form.input.account}
                label={tr("project.repository.connectDialog.account")}
                disabled={state.loading}
                items={sourceItems}
              />
            )}
            {values.account && (
              <Control
                select
                input={form.input.repo}
                label={tr("project.repository.connectDialog.repository")}
                disabled={state.loading || repositories.loading}
                items={(repositories.data ?? []).map((it) => ({
                  value: String(it.id),
                  label: it.fullPath,
                }))}
              />
            )}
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
                disabled={!values.account || !values.repo}
                loading={state.loading}
                data-testid="repository-connect-submit"
              >
                {tr("project.repository.connectDialog.submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
      {adding && (
        <ProjectSettingsAccountAddDialog
          open
          onOpenChange={setAdding}
          projectId={props.projectId}
          provider="github"
          onAdded={() => {
            void accounts.refetch();
          }}
        />
      )}
    </Dialog>
  );
};

export default ProjectSettingsRepositoryConnectDialog;
