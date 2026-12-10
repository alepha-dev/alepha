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

import type { AgentHostController } from "../../../../../api/controllers/AgentHostController.ts";
import type { ProjectAgentAccountController } from "../../../../../api/controllers/ProjectAgentAccountController.ts";
import type { AgentAccountResource } from "../../../../../api/schemas/agentAccountResourceSchema.ts";
import { agentSpecOf } from "../../../../../api/schemas/agentRegistry.ts";
import type { HostJobToolQuota } from "../../../../../api/schemas/hostInventoryJobsSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import type { I18n } from "../../../services/I18n.ts";
import { AgentAvatar } from "../../shared/AgentAvatar.tsx";
import { AgentQuotaBar } from "../../shared/AgentQuotaBar.tsx";
import { useRank } from "../../shared/useRank.ts";
import ProjectSettingsAgentAccountAddDialog from "./ProjectSettingsAgentAccountAddDialog.tsx";
import ProjectSettingsAgentAccountLendDialog from "./ProjectSettingsAgentAccountLendDialog.tsx";

/**
 * Settings > Hosts > Accounts (#Q4637, epic #E187, #Q4921, #Q4935): what the
 * project's jobs sign an agent CLI in with — its own accounts, accounts lent
 * from another project, and the `<Agent> (host)` sign-ins on the project's
 * default Agent host (#Q4914) — all in one table with each row carrying its
 * agent's logo.
 *
 * An account row says what it is (its kind, the last four characters of its
 * secret, who added it, when a job last used it) and never the secret: no
 * read answers it. A host sign-in row shows its kind, which host holds the
 * sign-in, and its usage quota, offering only Set as default. One Default
 * badge spans both kinds; a revoked account is greyed and keeps only Delete.
 *
 * `agent_account:read` lists them, `agent_account:manage` changes them; the
 * controls a rank without it would be refused are disabled or left out, a
 * UX hint, since the server checks every write.
 */
const ProjectSettingsAgentAccountsPage = () => {
  const { tr } = useI18n<I18n, "en">();
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<ProjectAgentAccountController>();
  const hostsApi = useClient<AgentHostController>();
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

  const hosts = useQuery(
    {
      enabled: projectId !== undefined && canRead,
      key: ["project-agent-hosts", projectId],
      handler: () =>
        hostsApi.listProjectAgentHosts({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [hostsApi, projectId, canRead],
  );

  const hostLabel = (agent: string) =>
    tr("agents.hostOption", { args: [agentSpecOf(agent)?.name ?? agent] });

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

  const setDefaultHostAgent = useAction<[agent: string], void>(
    {
      handler: async (_ctx, agent) => {
        if (projectId === undefined) return;
        await api.setDefaultHostAgent({
          params: { projectId },
          body: { agent },
        });
        toaster.success(
          tr("agentAccounts.toast.default", { args: [hostLabel(agent)] }),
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
    setDefaultHostAgent.loading ||
    rename.loading ||
    revoke.loading ||
    remove.loading ||
    unlend.loading;

  const accountRows: AgentAccountTableRow[] = (list.data?.items ?? []).map(
    (account) => ({
      rowKind: "account",
      id: account.id,
      name: account.name,
      agent: account.agent,
      account,
    }),
  );

  const hostItems = hosts.data?.items ?? [];
  const defaultHost = hostItems.find((it) => it.default) ?? hostItems[0];
  const defaultAgent = list.data?.defaultAgent;
  const hostRows: AgentAccountTableRow[] = [];
  if (defaultHost) {
    const signedInTools = (defaultHost.tools ?? []).filter(
      (tool) =>
        tool.kind === "agent" &&
        tool.found &&
        !tool.error &&
        tool.signedIn === true &&
        agentSpecOf(tool.name) !== undefined,
    );
    for (const tool of signedInTools) {
      hostRows.push({
        rowKind: "host",
        id: `host:${defaultHost.slug}:${tool.name}`,
        name: hostLabel(tool.name),
        agent: tool.name,
        hostSlug: defaultHost.slug,
        isDefault: defaultAgent === tool.name,
        signedIn: true,
        quota: tool.quota,
      });
    }
    // The default, signed out on this host: still listed so the table never
    // hides what runs take.
    if (defaultAgent && !signedInTools.some((it) => it.name === defaultAgent)) {
      hostRows.push({
        rowKind: "host",
        id: `host:${defaultHost.slug}:${defaultAgent}`,
        name: hostLabel(defaultAgent),
        agent: defaultAgent,
        hostSlug: defaultHost.slug,
        isDefault: true,
        signedIn: false,
      });
    }
  }

  const rows: AgentAccountTableRow[] = [...accountRows, ...hostRows];
  const loading = list.loading || (rows.length === 0 && hosts.loading);
  const queryData =
    list.data !== undefined && (rows.length > 0 || !hosts.loading)
      ? rows
      : undefined;

  const rowActions = (
    row: AgentAccountTableRow,
  ): RowActionEntry<AgentAccountTableRow>[] => {
    if (!canManage) return [];
    if (row.rowKind === "host") {
      if (!row.signedIn || row.isDefault) return [];
      return [
        {
          icon: Star,
          label: tr("agentAccounts.action.setDefault"),
          disabled: () => busy,
          onClick: () => void setDefaultHostAgent.run(row.agent),
        },
      ];
    }
    const { account } = row;
    const actions: RowActionEntry<AgentAccountTableRow>[] = [];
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
  const dim = (row: AgentAccountTableRow) =>
    (row.rowKind === "account" && row.account.revokedAt) ||
    (row.rowKind === "host" && !row.signedIn)
      ? "opacity-60"
      : undefined;

  return (
    // Bleeds over the settings body's padding, as the Hosts tab does.
    <div className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6">
      <DataTable<AgentAccountTableRow>
        className="min-h-0 flex-1"
        flat
        data={rows}
        query={{ data: queryData, loading }}
        rowKey={(row) => row.id}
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
            sortValue: (row) => row.name,
            cell: (row) => {
              const isDefault =
                row.rowKind === "account"
                  ? row.account.isDefault
                  : row.isDefault;
              return (
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-2 text-sm font-medium",
                    dim(row),
                  )}
                  data-testid={
                    row.rowKind === "host"
                      ? "host-agent-row"
                      : "agent-account-row"
                  }
                  data-agent={row.agent}
                >
                  <AgentAvatar agent={row.agent} className="size-6" />
                  <span className="truncate">{row.name}</span>
                  {isDefault && (
                    <Badge
                      variant="secondary"
                      data-testid="agent-account-default"
                    >
                      {tr("agentAccounts.default")}
                    </Badge>
                  )}
                  {row.rowKind === "account" && row.account.revokedAt && (
                    <Badge
                      variant="outline"
                      data-testid="agent-account-revoked"
                    >
                      {tr("agentAccounts.revoked")}
                    </Badge>
                  )}
                  {row.rowKind === "host" && !row.signedIn && (
                    <Badge variant="outline">
                      {tr("agentAccounts.signedOut")}
                    </Badge>
                  )}
                </span>
              );
            },
          },
          kind: {
            label: tr("agentAccounts.table.kind"),
            cell: (row) => (
              <span className={cn("text-sm", dim(row))}>
                {row.rowKind === "host"
                  ? tr("agentAccounts.kind.host")
                  : tr(`agentAccounts.kind.${row.account.kind}`)}
              </span>
            ),
          },
          hint: {
            label: tr("agentAccounts.table.secret"),
            cell: (row) =>
              row.rowKind === "account" ? (
                <span
                  className={cn(
                    "text-muted-foreground font-mono text-xs",
                    dim(row),
                  )}
                  data-testid="agent-account-hint"
                >
                  ...{row.account.hint}
                </span>
              ) : null,
          },
          quota: {
            label: tr("agentAccounts.table.quota"),
            cell: (row) =>
              row.rowKind === "host" ? (
                row.signedIn ? (
                  <AgentQuotaBar quota={row.quota} />
                ) : (
                  <span
                    className="text-muted-foreground text-xs"
                    data-testid="host-agent-signed-out"
                  >
                    {tr("agentAccounts.hostAgents.signedOut", {
                      args: [row.hostSlug],
                    })}
                  </span>
                )
              ) : null,
          },
          origin: {
            label: tr("agentAccounts.table.origin"),
            cell: (row) => {
              if (row.rowKind === "host") {
                return (
                  <Badge
                    variant="outline"
                    className={dim(row)}
                    data-testid="host-agent-origin"
                  >
                    {tr("agentAccounts.origin.host", {
                      args: [row.hostSlug],
                    })}
                  </Badge>
                );
              }
              const { account } = row;
              return account.isHome ? (
                <span className={cn("flex items-center gap-2", dim(row))}>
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
                <Badge variant="outline" className={dim(row)}>
                  {tr("agentAccounts.origin.lent", {
                    args: [account.home.title],
                  })}
                </Badge>
              );
            },
          },
          createdBy: {
            label: tr("agentAccounts.table.addedBy"),
            cell: (row) =>
              row.rowKind === "account" ? (
                <span
                  className={cn(
                    "text-muted-foreground truncate text-xs",
                    dim(row),
                  )}
                >
                  {row.account.createdBy?.name ?? ""}
                </span>
              ) : null,
          },
          lastUsedAt: {
            label: tr("agentAccounts.table.lastUsed"),
            sortable: true,
            sortValue: (row) =>
              row.rowKind === "account" ? (row.account.lastUsedAt ?? "") : "",
            cell: (row) =>
              row.rowKind === "account" ? (
                row.account.lastUsedAt ? (
                  <TimeAgo
                    value={row.account.lastUsedAt}
                    className={cn("text-muted-foreground text-xs", dim(row))}
                  />
                ) : (
                  <span
                    className={cn("text-muted-foreground text-xs", dim(row))}
                  >
                    {tr("agentAccounts.neverUsed")}
                  </span>
                )
              ) : null,
          },
        }}
      />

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

type AgentAccountTableRow =
  | {
      rowKind: "account";
      id: string;
      name: string;
      agent: string;
      account: AgentAccountResource;
    }
  | {
      rowKind: "host";
      id: string;
      name: string;
      agent: string;
      hostSlug: string;
      isDefault: boolean;
      signedIn: boolean;
      quota?: HostJobToolQuota[];
    };

export default ProjectSettingsAgentAccountsPage;
