import { Badge, cn, TimeAgo, useDialog, useToast } from "@alepha/ui";
import { DataTable, type RowActionEntry } from "@alepha/ui/table";
import { useAction, useClient, useQuery, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  Ban,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  Star,
  Trash2,
  Unlink,
} from "lucide-react";
import { useState } from "react";

import type { ProjectAgentAccountController } from "../../../../../api/controllers/ProjectAgentAccountController.ts";
import type { AgentAccountResource } from "../../../../../api/schemas/agentAccountResourceSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import type { I18n } from "../../../services/I18n.ts";
import { useRank } from "../../shared/useRank.ts";
import ProjectSettingsAgentAccountAddDialog from "./ProjectSettingsAgentAccountAddDialog.tsx";
import ProjectSettingsAgentAccountLendDialog from "./ProjectSettingsAgentAccountLendDialog.tsx";

/**
 * Settings > General > Agent accounts (#Q4637, epic #E187): what the
 * project's jobs sign an agent CLI in with, its own and the ones another
 * project lends it, beside the hosts they run on.
 *
 * A row says what the account is (its kind, the last four characters of its
 * secret, who added it, when a job last used it) and never the secret: no
 * read answers it. The project's default carries a badge, a revoked account
 * is greyed and keeps only Delete.
 *
 * `agent_account:read` lists them, `agent_account:manage` changes them; the
 * controls a rank without it would be refused are disabled or left out, a
 * UX hint, since the server checks every write. The columns are a record, so
 * an Agent column joins them the day a second agent CLI does.
 */
const ProjectSettingsAgentAccountsPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<ProjectAgentAccountController>();
  const [project] = useStore(currentProjectAtom);
  const canRead = can("agent_account:read");
  const canManage = can("agent_account:manage");
  const [adding, setAdding] = useState(false);
  const [lending, setLending] = useState<AgentAccountResource | undefined>();

  const projectId = project?.id;
  const key = ["project-agent-accounts", projectId];
  const list = useQuery(
    {
      enabled: projectId !== undefined && canRead,
      key,
      handler: () =>
        api.listAgentAccounts({ params: { projectId: projectId as number } }),
    },
    [api, projectId, canRead],
  );

  const setDefault = useAction<[account: AgentAccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        await api.setDefaultAgentAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(
          tr("agentAccounts.toast.default", { args: [account.name] }),
        );
      },
      invalidates: [key],
    },
    [api, projectId],
  );

  const rename = useAction<[account: AgentAccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const name = await dialog.prompt({
          title: tr("agentAccounts.rename.title", { args: [account.name] }),
          label: tr("agentAccounts.table.name"),
          defaultValue: account.name,
          confirmLabel: tr("agentAccounts.action.rename"),
          cancelLabel: tr("agentAccounts.cancel"),
          validate: (value) =>
            value.trim().length === 0 || value.trim().length > 64
              ? tr("agentAccounts.rename.invalid")
              : null,
        });
        if (!name || name.trim() === account.name) return;
        await api.renameAgentAccount({
          params: { projectId, account: account.id },
          body: { name: name.trim() },
        });
        toaster.success(tr("agentAccounts.toast.renamed"));
      },
      invalidates: [key],
    },
    [api, projectId, dialog],
  );

  const revoke = useAction<[account: AgentAccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("agentAccounts.revoke.title", { args: [account.name] }),
          description: tr("agentAccounts.revoke.description"),
          confirmLabel: tr("agentAccounts.action.revoke"),
          cancelLabel: tr("agentAccounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.revokeAgentAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(
          tr("agentAccounts.toast.revoked", { args: [account.name] }),
        );
      },
      invalidates: [key],
    },
    [api, projectId, dialog],
  );

  const remove = useAction<[account: AgentAccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("agentAccounts.delete.title", { args: [account.name] }),
          description: tr("agentAccounts.delete.description"),
          confirmLabel: tr("agentAccounts.action.delete"),
          cancelLabel: tr("agentAccounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.deleteAgentAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(
          tr("agentAccounts.toast.deleted", { args: [account.name] }),
        );
      },
      invalidates: [key],
    },
    [api, projectId, dialog],
  );

  /**
   * Ends a loan: from the home, `borrower` is the project it is lent to;
   * from the borrower, it is this project.
   */
  const unlend = useAction<
    [account: AgentAccountResource, borrower: { id: number; title: string }],
    void
  >(
    {
      handler: async (_ctx, account, borrower) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("agentAccounts.unlend.title", {
            args: [account.name, borrower.title],
          }),
          description: tr("agentAccounts.unlend.description"),
          confirmLabel: tr("agentAccounts.action.unlend"),
          cancelLabel: tr("agentAccounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.unlendAgentAccount({
          // The account resolves from this project on either side: its own,
          // or one lent to it.
          params: { projectId, account: account.id, borrowerId: borrower.id },
        });
        toaster.success(tr("agentAccounts.toast.unlent"));
      },
      invalidates: [key],
    },
    [api, projectId, dialog],
  );

  if (!project) return null;

  if (!canRead) {
    return (
      <p
        className="text-muted-foreground text-sm"
        data-testid="agent-accounts-forbidden"
      >
        {tr("agentAccounts.notReadable")}
      </p>
    );
  }

  const busy =
    setDefault.loading ||
    rename.loading ||
    revoke.loading ||
    remove.loading ||
    unlend.loading;

  const rowActions = (
    account: AgentAccountResource,
  ): RowActionEntry<AgentAccountResource>[] => {
    if (!canManage) return [];
    const actions: RowActionEntry<AgentAccountResource>[] = [];
    if (!account.revokedAt && !account.isDefault) {
      actions.push({
        icon: Star,
        label: tr("agentAccounts.action.setDefault"),
        disabled: () => busy,
        separatorAfter: true,
        onClick: () => void setDefault.run(account),
      });
    }
    if (account.isHome) {
      if (!account.revokedAt) {
        actions.push({
          icon: Pencil,
          label: tr("agentAccounts.action.rename"),
          disabled: () => busy,
          onClick: () => void rename.run(account),
        });
        actions.push({
          icon: Link2,
          label: tr("agentAccounts.action.lend"),
          disabled: () => busy,
          onClick: () => setLending(account),
        });
      }
      actions.push({
        icon: Unlink,
        label: tr("agentAccounts.action.unlend"),
        children: (account.lentTo ?? []).map((borrower) => ({
          label: borrower.title,
          disabled: () => busy,
          onClick: () => void unlend.run(account, borrower),
        })),
      });
      if (!account.revokedAt) {
        actions.push({
          icon: Ban,
          label: tr("agentAccounts.action.revoke"),
          destructive: true,
          disabled: () => busy,
          onClick: () => void revoke.run(account),
        });
      }
      actions.push({
        icon: Trash2,
        label: tr("agentAccounts.action.delete"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void remove.run(account),
      });
    } else {
      actions.push({
        icon: Unlink,
        label: tr("agentAccounts.action.return"),
        destructive: true,
        disabled: () => busy,
        onClick: () =>
          void unlend.run(account, { id: project.id, title: project.title }),
      });
    }
    return actions;
  };

  // Greyed, every cell of it: the table has no row class.
  const dim = (account: AgentAccountResource) =>
    account.revokedAt ? "opacity-60" : undefined;

  return (
    // Bleeds over the settings body's padding, as the Hosts tab does.
    <div className="-m-4 flex min-h-0 flex-1 flex-col gap-4 md:-m-6">
      {list.data && (
        <DataTable<AgentAccountResource>
          className="min-h-0 flex-1"
          flat
          data={list.data.items}
          rowKey={(account) => account.id}
          defaultSize={100}
          actions={[
            {
              icon: Plus,
              label: tr("agentAccounts.add"),
              primary: true,
              disabled: !canManage,
              onClick: () => setAdding(true),
            },
          ]}
          emptyState={{
            icon: KeyRound,
            title: tr("agentAccounts.empty"),
            description: canManage ? undefined : tr("agentAccounts.notAllowed"),
          }}
          rowActions={rowActions}
          columns={{
            name: {
              label: tr("agentAccounts.table.name"),
              sortable: true,
              cell: (account) => (
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-2 text-sm font-medium",
                    dim(account),
                  )}
                  data-testid="agent-account-row"
                >
                  <span className="truncate">{account.name}</span>
                  {account.isDefault && (
                    <Badge
                      variant="secondary"
                      data-testid="agent-account-default"
                    >
                      {tr("agentAccounts.default")}
                    </Badge>
                  )}
                  {account.revokedAt && (
                    <Badge
                      variant="outline"
                      data-testid="agent-account-revoked"
                    >
                      {tr("agentAccounts.revoked")}
                    </Badge>
                  )}
                </span>
              ),
            },
            kind: {
              label: tr("agentAccounts.table.kind"),
              cell: (account) => (
                <span className={cn("text-sm", dim(account))}>
                  {account.kind === "subscription"
                    ? tr("agentAccounts.kind.subscription")
                    : account.kind === "github_token"
                      ? tr("agentAccounts.kind.github_token")
                      : tr("agentAccounts.kind.api_key")}
                </span>
              ),
            },
            hint: {
              label: tr("agentAccounts.table.secret"),
              cell: (account) => (
                <span
                  className={cn(
                    "text-muted-foreground font-mono text-xs",
                    dim(account),
                  )}
                  data-testid="agent-account-hint"
                >
                  ...{account.hint}
                </span>
              ),
            },
            origin: {
              label: tr("agentAccounts.table.origin"),
              cell: (account) =>
                account.isHome ? (
                  <span className={cn("flex items-center gap-2", dim(account))}>
                    <Badge variant="secondary">
                      {tr("agentAccounts.origin.home")}
                    </Badge>
                    {(account.lentTo?.length ?? 0) > 0 && (
                      <span className="text-muted-foreground truncate text-xs">
                        {tr("agentAccounts.lentTo", {
                          args: [
                            (account.lentTo ?? [])
                              .map((it) => it.title)
                              .join(", "),
                          ],
                        })}
                      </span>
                    )}
                  </span>
                ) : (
                  <Badge variant="outline" className={dim(account)}>
                    {tr("agentAccounts.origin.lent", {
                      args: [account.home.title],
                    })}
                  </Badge>
                ),
            },
            createdBy: {
              label: tr("agentAccounts.table.addedBy"),
              cell: (account) => (
                <span
                  className={cn(
                    "text-muted-foreground truncate text-xs",
                    dim(account),
                  )}
                >
                  {account.createdBy?.name ?? ""}
                </span>
              ),
            },
            lastUsedAt: {
              label: tr("agentAccounts.table.lastUsed"),
              sortable: true,
              sortValue: (account) => account.lastUsedAt ?? "",
              cell: (account) =>
                account.lastUsedAt ? (
                  <TimeAgo
                    value={account.lastUsedAt}
                    className={cn(
                      "text-muted-foreground text-xs",
                      dim(account),
                    )}
                  />
                ) : (
                  <span
                    className={cn(
                      "text-muted-foreground text-xs",
                      dim(account),
                    )}
                  >
                    {tr("agentAccounts.neverUsed")}
                  </span>
                ),
            },
          }}
        />
      )}

      {adding && (
        <ProjectSettingsAgentAccountAddDialog
          open
          onOpenChange={setAdding}
          projectId={project.id}
          onAdded={() => void list.refetch()}
        />
      )}

      {lending && (
        <ProjectSettingsAgentAccountLendDialog
          open
          onOpenChange={(next) => !next && setLending(undefined)}
          projectId={project.id}
          account={lending}
          onLent={() => void list.refetch()}
        />
      )}
    </div>
  );
};

export default ProjectSettingsAgentAccountsPage;
