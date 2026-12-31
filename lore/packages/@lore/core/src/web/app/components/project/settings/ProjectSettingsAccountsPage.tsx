import { Badge, cn, TimeAgo, useDialog, useToast } from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import {
  ArrowRightLeft,
  Ban,
  Blocks,
  Layers,
  KeyRound,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  RotateCcwKey,
  Server,
  Share2,
  Star,
  Trash2,
  Tag,
  Unlink,
} from "lucide-react";
import { useState } from "react";

import type { AccountController } from "../../../../../api/controllers/AccountController.ts";
import type { AgentHostController } from "../../../../../api/controllers/AgentHostController.ts";
import type { AccountResource } from "../../../../../api/schemas/accountResourceSchema.ts";
import { ACCOUNT_NO_DEFAULT_CAPABILITIES } from "../../../../../api/schemas/accountStatuses.ts";
import { agentSpecOf } from "../../../../../api/schemas/agentRegistry.ts";
import type { HostJobToolQuota } from "../../../../../api/schemas/hostInventoryJobsSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { AgentAvatar } from "../../shared/AgentAvatar.tsx";
import { AgentQuotaBar } from "../../shared/AgentQuotaBar.tsx";
import { ProviderAvatar } from "../../shared/ProviderAvatar.tsx";
import { useRank } from "../../shared/useRank.ts";
import AccountQuotaCell from "./AccountQuotaCell.tsx";
import ProjectSettingsAccountAddDialog from "./ProjectSettingsAccountAddDialog.tsx";
import ProjectSettingsAccountLendDialog from "./ProjectSettingsAccountLendDialog.tsx";
import ProjectSettingsAccountRotateDialog from "./ProjectSettingsAccountRotateDialog.tsx";

/**
 * Settings > Hosts > Accounts (#Q4961, epic #E206): every credential the
 * project deploys, routes and runs agents with, Cloudflare, Claude and
 * Copilot, its own and the ones lent to it, plus the `<Agent> (host)`
 * sign-ins of its default Agent host (#Q4914), in one table.
 *
 * A row says what the account is (its provider, the capabilities it serves
 * here, the last four characters of its secret, its status, which
 * capabilities it is the default for, when it was last verified and used)
 * and never the secret: no read answers it. Its menu sets it as a default
 * per capability, verifies it again, rotates it, renames, lends (for a
 * subset of its capabilities), moves, revokes or deletes it. A revoked
 * account is greyed and keeps only Delete.
 *
 * `account:read` lists them, `account:manage` changes them, `account:lend`
 * lends them; the controls a rank without one would be refused are left
 * out, a UX hint, since the server checks every write. The host sign-ins
 * are read with `account:read`, as before.
 */
const ProjectSettingsAccountsPage = () => {
  const { tr } = useI18n();
  const dateTime = useInject(DateTimeProvider);
  const { can } = useRank();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<AccountController>();
  const agentApi = useClient<AgentHostController>();
  const hostsApi = useClient<AgentHostController>();
  const [project] = useStore(currentProjectAtom);
  const canRead = can("account:read");
  const canManage = can("account:manage");
  const canLend = can("account:lend");
  const canReadAgents = can("account:read");
  const [adding, setAdding] = useState(false);
  const [rotating, setRotating] = useState<AccountResource | undefined>();
  const [lending, setLending] = useState<
    { account: AccountResource; mode: "lend" | "move" } | undefined
  >();

  const projectId = project?.id;
  // Every action below invalidates these reads: `keepPreviousData` holds the
  // rows on screen through the refetch, instead of the table's skeleton
  // (#Q5932). An answer carries the project it was read for, since it would
  // also hold one project's accounts under the next.
  const key = ["project-accounts", projectId];
  const list = useQuery(
    {
      enabled: projectId !== undefined && canRead,
      key,
      keepPreviousData: true,
      handler: async () => ({
        projectId,
        items: (
          await api.listAccounts({
            params: { projectId: projectId as number },
            query: {},
          })
        ).items,
      }),
    },
    [api, projectId, canRead],
  );
  const accounts =
    list.data?.projectId === projectId ? list.data?.items : undefined;

  // The host-agent default (#Q4914) and its sign-ins, read as before.
  const agentKey = ["project-agent-accounts", projectId];
  const agents = useQuery(
    {
      enabled: projectId !== undefined && canReadAgents,
      // Under `agentKey`, so what invalidates it reaches this too; apart
      // from it, since `useAgentRunDefaults` stores the bare answer there.
      key: [...agentKey, "settings"],
      keepPreviousData: true,
      handler: async () => ({
        projectId,
        defaultAgent: (
          await agentApi.listAgentAccounts({
            params: { projectId: projectId as number },
          })
        ).defaultAgent,
      }),
      onError: () => {},
    },
    [agentApi, projectId, canReadAgents],
  );
  const hosts = useQuery(
    {
      enabled: projectId !== undefined && canReadAgents,
      key: ["project-agent-hosts", projectId],
      handler: () =>
        hostsApi.listProjectAgentHosts({
          params: { projectId: projectId as number },
        }),
      onError: () => {},
    },
    [hostsApi, projectId, canReadAgents],
  );

  const capabilityLabel = (capability: string) =>
    tr(`accounts.capability.${capability}` as never);
  const providerLabel = (provider: string) =>
    tr(`accounts.provider.${provider}` as never);
  const hostLabel = (agent: string) =>
    tr("agents.hostOption", { args: [agentSpecOf(agent)?.name ?? agent] });

  const setDefault = useAction<
    [account: AccountResource, capability: string],
    void
  >(
    {
      handler: async (_ctx, account, capability) => {
        if (projectId === undefined) return;
        await api.setDefaultAccount({
          params: { projectId, account: account.id },
          body: { capability },
        });
        toaster.success(
          tr("accounts.toast.default", {
            args: [account.name, capabilityLabel(capability)],
          }),
        );
      },
      invalidates: [key, agentKey],
    },
    [api, projectId],
  );

  const setDefaultHostAgent = useAction<[agent: string], void>(
    {
      handler: async (_ctx, agent) => {
        if (projectId === undefined) return;
        await agentApi.setDefaultHostAgent({
          params: { projectId },
          body: { agent },
        });
        toaster.success(
          tr("accounts.toast.default", {
            args: [hostLabel(agent), capabilityLabel("agent")],
          }),
        );
      },
      invalidates: [key, agentKey],
    },
    [agentApi, projectId],
  );

  const verify = useAction<[account: AccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const verified = await api.verifyAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(
          tr("accounts.toast.verified", {
            args: [
              verified.name,
              tr(`accounts.status.${verified.status}` as never),
            ],
          }),
        );
      },
      invalidates: [key],
    },
    [api, projectId],
  );

  const rename = useAction<[account: AccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const name = await dialog.prompt({
          title: tr("accounts.rename.title", { args: [account.name] }),
          label: tr("accounts.table.name"),
          defaultValue: account.name,
          confirmLabel: tr("accounts.action.rename"),
          cancelLabel: tr("accounts.cancel"),
          validate: (value) =>
            value.trim().length === 0 || value.trim().length > 64
              ? tr("accounts.rename.invalid")
              : null,
        });
        if (!name || name.trim() === account.name) return;
        await api.updateAccount({
          params: { projectId, account: account.id },
          body: { name: name.trim() },
        });
        toaster.success(tr("accounts.toast.renamed"));
      },
      invalidates: [key, agentKey],
    },
    [api, projectId, dialog],
  );

  const revoke = useAction<[account: AccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("accounts.revoke.title", { args: [account.name] }),
          description: tr("accounts.revoke.description"),
          confirmLabel: tr("accounts.action.revoke"),
          cancelLabel: tr("accounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.revokeAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(tr("accounts.toast.revoked", { args: [account.name] }));
      },
      invalidates: [key, agentKey],
    },
    [api, projectId, dialog],
  );

  const remove = useAction<[account: AccountResource], void>(
    {
      handler: async (_ctx, account) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("accounts.delete.title", { args: [account.name] }),
          description: tr("accounts.delete.description"),
          confirmLabel: tr("accounts.action.delete"),
          cancelLabel: tr("accounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.deleteAccount({
          params: { projectId, account: account.id },
        });
        toaster.success(tr("accounts.toast.deleted", { args: [account.name] }));
      },
      invalidates: [key, agentKey],
    },
    [api, projectId, dialog],
  );

  /**
   * Ends a loan: from the home, `borrower` is the project it is lent to;
   * from the borrower, it is this project.
   */
  const unlend = useAction<
    [account: AccountResource, borrower: { id: number; title: string }],
    void
  >(
    {
      handler: async (_ctx, account, borrower) => {
        if (projectId === undefined) return;
        const ok = await dialog.confirm({
          title: tr("accounts.unlend.title", {
            args: [account.name, borrower.title],
          }),
          description: tr("accounts.unlend.description"),
          confirmLabel: tr("accounts.action.unlend"),
          cancelLabel: tr("accounts.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await api.unlendAccount({
          params: { projectId, account: account.id, borrowerId: borrower.id },
        });
        toaster.success(tr("accounts.toast.unlent"));
      },
      invalidates: [key, agentKey],
    },
    [api, projectId, dialog],
  );

  if (!project) return null;

  if (!canRead) {
    return (
      <p
        className="text-muted-foreground text-sm"
        data-testid="accounts-forbidden"
      >
        {tr("accounts.notReadable")}
      </p>
    );
  }

  const busy =
    setDefault.loading ||
    setDefaultHostAgent.loading ||
    verify.loading ||
    rename.loading ||
    revoke.loading ||
    remove.loading ||
    unlend.loading;

  // A host agent as the default (#Q4914) outranks any account's mark.
  const defaultAgent =
    // A failed refetch says nothing of the default: not the one before.
    !agents.error && agents.data?.projectId === projectId
      ? agents.data?.defaultAgent
      : undefined;
  const defaultsOf = (account: AccountResource) =>
    account.defaultFor.filter((it) => !(it === "agent" && defaultAgent));

  const accountRows: AccountTableRow[] = (accounts ?? []).map((account) => ({
    rowKind: "account",
    id: account.id,
    name: account.name,
    account,
  }));

  // The agents signed in on every machine Auto may take (#Q6755): its Auto
  // and Spare ones, each row naming its machine.
  const poolHosts = (hosts.data?.items ?? []).filter(
    (it) => it.newRuns !== "named",
  );
  const hostRows: AccountTableRow[] = [];
  let defaultSignedIn = false;
  for (const host of poolHosts) {
    const signedInTools = (host.tools ?? []).filter(
      (tool) =>
        tool.kind === "agent" &&
        tool.found &&
        !tool.error &&
        tool.signedIn === true &&
        agentSpecOf(tool.name) !== undefined,
    );
    for (const tool of signedInTools) {
      if (tool.name === defaultAgent) defaultSignedIn = true;
      hostRows.push({
        rowKind: "host",
        id: `host:${host.slug}:${tool.name}`,
        name: hostLabel(tool.name),
        agent: tool.name,
        hostSlug: host.slug,
        isDefault: defaultAgent === tool.name,
        signedIn: true,
        quota: tool.quota,
      });
    }
  }
  // The default, signed in on none of them: still one row, so the table
  // never hides what runs take.
  if (defaultAgent && !defaultSignedIn && poolHosts[0]) {
    hostRows.push({
      rowKind: "host",
      id: `host:${poolHosts[0].slug}:${defaultAgent}`,
      name: hostLabel(defaultAgent),
      agent: defaultAgent,
      hostSlug: poolHosts[0].slug,
      isDefault: true,
      signedIn: false,
    });
  }

  const rows: AccountTableRow[] = [...accountRows, ...hostRows];
  const loading = list.loading || (rows.length === 0 && hosts.loading);
  const queryData =
    accounts !== undefined && (rows.length > 0 || !hosts.loading)
      ? rows
      : undefined;

  // The filter bar (#Q5157), client-side over the rows already read: its
  // choices are the values the rows carry.
  const providerOf = (row: AccountTableRow) =>
    row.rowKind === "account" ? row.account.provider : row.agent;
  const providerName = (provider: string) =>
    agentSpecOf(provider)?.name ?? providerLabel(provider);
  const capabilitiesOf = (row: AccountTableRow) =>
    row.rowKind === "account" ? row.account.capabilities : ["agent"];
  const originsOf = (row: AccountTableRow): AccountOrigin[] => {
    if (row.rowKind === "host") return [];
    const { account } = row;
    if (!account.isHome) return ["lentIn"];
    return (account.lentTo?.length ?? 0) > 0 ? ["home", "lentOut"] : ["home"];
  };
  const unique = (values: string[]) => [...new Set(values)].sort();
  const providers = unique(rows.map(providerOf));
  const capabilities = unique(rows.flatMap(capabilitiesOf));
  const hostSlugs = unique(
    hostRows.flatMap((row) => (row.rowKind === "host" ? [row.hostSlug] : [])),
  );
  const fields = {
    kind: {
      schema: z.array(z.string()),
      label: tr("accounts.filter.kind"),
      icon: Layers,
      items: [
        { value: "account", label: tr("accounts.filter.kind.account") },
        { value: "host", label: tr("accounts.kind.host") },
      ],
      control: { clearLabel: tr("accounts.filter.any.kind") },
    },
    host: {
      schema: z.array(z.string()),
      label: tr("accounts.filter.host"),
      icon: Server,
      hidden: hostSlugs.length === 0,
      items: hostSlugs.map((slug) => ({ value: slug, label: slug })),
      control: { clearLabel: tr("accounts.filter.any.host") },
    },
    origin: {
      schema: z.array(z.string()),
      label: tr("accounts.table.origin"),
      icon: Share2,
      column: "origin",
      items: [
        { value: "home", label: tr("accounts.origin.home") },
        { value: "lentOut", label: tr("accounts.filter.origin.lentOut") },
        { value: "lentIn", label: tr("accounts.filter.origin.lentIn") },
      ],
      control: { clearLabel: tr("accounts.filter.any.origin") },
    },
    provider: {
      schema: z.array(z.string()),
      label: tr("accounts.table.provider"),
      icon: Tag,
      column: "provider",
      items: providers.map((value) => ({
        value,
        label: providerName(value),
      })),
      control: { clearLabel: tr("accounts.filter.any.provider") },
    },
    capability: {
      schema: z.array(z.string()),
      label: tr("accounts.filter.capability"),
      icon: Blocks,
      column: "capabilities",
      items: capabilities.map((value) => ({
        value,
        label: capabilityLabel(value),
      })),
      control: { clearLabel: tr("accounts.filter.any.capability") },
    },
  } satisfies DataTableFilterFields;

  const rowActions = (
    row: AccountTableRow,
  ): RowActionEntry<AccountTableRow>[] => {
    if (row.rowKind === "host") {
      if (!canManage || !row.signedIn || row.isDefault) return [];
      return [
        {
          icon: Star,
          label: tr("accounts.action.setDefault"),
          disabled: () => busy,
          onClick: () => void setDefaultHostAgent.run(row.agent),
        },
      ];
    }
    const { account } = row;
    const actions: RowActionEntry<AccountTableRow>[] = [];
    const live = !account.revokedAt;
    const defaults = defaultsOf(account);
    const open = account.capabilities.filter(
      (it) =>
        !defaults.includes(it) && !ACCOUNT_NO_DEFAULT_CAPABILITIES.includes(it),
    );
    if (canManage && live && open.length > 0) {
      actions.push({
        icon: Star,
        label: tr("accounts.action.setDefault"),
        separatorAfter: true,
        children: open.map((capability) => ({
          label: capabilityLabel(capability),
          disabled: () => busy,
          onClick: () => void setDefault.run(account, capability),
        })),
      });
    }
    if (!account.isHome) {
      actions.push({
        icon: Unlink,
        label: tr("accounts.action.return"),
        destructive: true,
        disabled: () => busy,
        onClick: () =>
          void unlend.run(account, { id: project.id, title: project.title }),
      });
      return actions;
    }
    if (canManage && live) {
      actions.push(
        {
          icon: RefreshCw,
          label: tr("accounts.action.verify"),
          disabled: () => busy,
          onClick: () => void verify.run(account),
        },
        {
          icon: RotateCcwKey,
          label: tr("accounts.action.rotate"),
          disabled: () => busy,
          onClick: () => setRotating(account),
        },
        {
          icon: Pencil,
          label: tr("accounts.action.rename"),
          disabled: () => busy,
          onClick: () => void rename.run(account),
        },
      );
    }
    if (canLend && live) {
      actions.push({
        icon: Link2,
        label: tr("accounts.action.lend"),
        disabled: () => busy,
        onClick: () => setLending({ account, mode: "lend" }),
      });
    }
    if ((account.lentTo?.length ?? 0) > 0 && canLend) {
      actions.push({
        icon: Unlink,
        label: tr("accounts.action.unlend"),
        children: (account.lentTo ?? []).map((borrower) => ({
          label: borrower.title,
          disabled: () => busy,
          onClick: () => void unlend.run(account, borrower),
        })),
      });
    }
    if (canManage) {
      if (live) {
        actions.push(
          {
            icon: ArrowRightLeft,
            label: tr("accounts.action.move"),
            disabled: () => busy,
            onClick: () => setLending({ account, mode: "move" }),
          },
          {
            icon: Ban,
            label: tr("accounts.action.revoke"),
            destructive: true,
            disabled: () => busy,
            onClick: () => void revoke.run(account),
          },
        );
      }
      actions.push({
        icon: Trash2,
        label: tr("accounts.action.delete"),
        destructive: true,
        disabled: () => busy,
        onClick: () => void remove.run(account),
      });
    }
    return actions;
  };

  // Greyed, every cell of it: the table has no row class.
  const dim = (row: AccountTableRow) =>
    (row.rowKind === "account" && row.account.revokedAt) ||
    (row.rowKind === "host" && !row.signedIn)
      ? "opacity-60"
      : undefined;

  const statusTone = (status: string) =>
    status === "active"
      ? "success"
      : status === "invalid"
        ? "danger"
        : "neutral";

  return (
    // Bleeds over the settings body's padding, as the Hosts tab does.
    <div className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6">
      <DataTable<AccountTableRow, typeof fields>
        className="min-h-0 flex-1"
        flat
        data={rows}
        query={{ data: queryData, loading }}
        rowKey={(row) => row.id}
        defaultSize={100}
        filters={{ fields }}
        filter={(row, values) => {
          if (values.kind?.length && !values.kind.includes(row.rowKind)) {
            return false;
          }
          if (
            values.host?.length &&
            !(row.rowKind === "host" && values.host.includes(row.hostSlug))
          ) {
            return false;
          }
          if (
            values.origin?.length &&
            !originsOf(row).some((it) => values.origin!.includes(it))
          ) {
            return false;
          }
          if (
            values.provider?.length &&
            !values.provider.includes(providerOf(row))
          ) {
            return false;
          }
          if (
            values.capability?.length &&
            !capabilitiesOf(row).some((it) => values.capability!.includes(it))
          ) {
            return false;
          }
          return true;
        }}
        noMatchState={{ title: tr("accounts.filter.noMatch") }}
        actions={[
          {
            icon: Plus,
            label: tr("accounts.add"),
            disabled: !canManage,
            onClick: () => setAdding(true),
          },
        ]}
        emptyState={{
          icon: KeyRound,
          title: tr("accounts.empty"),
          description: canManage ? undefined : tr("accounts.notAllowed"),
        }}
        rowActions={rowActions}
        columns={{
          name: {
            label: tr("accounts.table.name"),
            sortable: true,
            mobile: "title",
            sortValue: (row) => row.name,
            cell: (row) => {
              const provider =
                row.rowKind === "account" ? row.account.provider : row.agent;
              const defaults =
                row.rowKind === "account"
                  ? defaultsOf(row.account)
                  : row.isDefault
                    ? ["agent"]
                    : [];
              return (
                <span
                  className={cn(
                    "flex min-w-0 items-center gap-2 text-sm font-medium",
                    dim(row),
                  )}
                  data-testid={
                    row.rowKind === "host" ? "host-agent-row" : "account-row"
                  }
                  data-provider={provider}
                >
                  {agentSpecOf(provider) ? (
                    <AgentAvatar agent={provider} className="size-6" />
                  ) : (
                    <ProviderAvatar provider={provider} className="size-6" />
                  )}
                  <span className="truncate">{row.name}</span>
                  {defaults.map((capability) => (
                    <Badge
                      key={capability}
                      variant="secondary"
                      data-testid="account-default"
                    >
                      {tr("accounts.defaultFor", {
                        args: [capabilityLabel(capability)],
                      })}
                    </Badge>
                  ))}
                </span>
              );
            },
          },
          provider: {
            label: tr("accounts.table.provider"),
            cell: (row) => (
              <span className={cn("text-sm", dim(row))}>
                {row.rowKind === "host"
                  ? tr("accounts.kind.host")
                  : row.account.config.kind
                    ? `${providerLabel(row.account.provider)}, ${tr(
                        `accounts.kind.${row.account.config.kind}` as never,
                      )}`
                    : providerLabel(row.account.provider)}
              </span>
            ),
          },
          capabilities: {
            label: tr("accounts.table.capabilities"),
            mobile: "badge",
            cell: (row) => (
              <span
                className={cn("flex flex-wrap gap-1", dim(row))}
                data-testid="account-capabilities"
              >
                {(row.rowKind === "account"
                  ? row.account.capabilities
                  : ["agent"]
                ).map((capability) => (
                  <Badge key={capability} variant="outline">
                    {capabilityLabel(capability)}
                  </Badge>
                ))}
              </span>
            ),
          },
          // Status is a badge on every row, and the quota bars have a
          // column of their own, so both read down the table (#Q5158).
          status: {
            label: tr("accounts.table.status"),
            cell: (row) =>
              row.rowKind === "account" ? (
                row.account.exhaustion ? (
                  // Out of credit (#Q5162): no job starts on it until a job
                  // of it succeeds or it is verified again.
                  <Badge
                    variant="tint"
                    tone="danger"
                    title={tr("accounts.exhausted.hint", {
                      args: [
                        row.account.exhaustion.reason.replace(
                          /^out_of_credit:\s*/,
                          "",
                        ),
                        dateTime
                          .of(row.account.exhaustion.retryAt)
                          .format("lll"),
                      ],
                    })}
                    data-testid="account-status"
                    data-exhausted="true"
                  >
                    {tr("accounts.status.exhausted")}
                  </Badge>
                ) : (
                  <Badge
                    variant="tint"
                    tone={statusTone(row.account.status)}
                    title={row.account.statusMessage}
                    data-testid="account-status"
                  >
                    {tr(`accounts.status.${row.account.status}` as never)}
                  </Badge>
                )
              ) : row.signedIn ? (
                <Badge
                  variant="tint"
                  tone="success"
                  data-testid="host-agent-status"
                >
                  {tr("accounts.signedIn")}
                </Badge>
              ) : (
                <Badge
                  variant="tint"
                  tone="neutral"
                  title={tr("accounts.hostAgents.signedOut", {
                    args: [row.hostSlug],
                  })}
                  data-testid="host-agent-signed-out"
                >
                  {tr("accounts.signedOut")}
                </Badge>
              ),
          },
          quota: {
            label: tr("accounts.table.quota"),
            cell: (row) =>
              row.rowKind === "account" ? (
                <AccountQuotaCell quota={row.account.quota} />
              ) : row.signedIn ? (
                <AgentQuotaBar quota={row.quota} />
              ) : null,
          },
          hint: {
            label: tr("accounts.table.secret"),
            cell: (row) =>
              row.rowKind === "account" && row.account.hint ? (
                <span
                  className={cn(
                    "text-muted-foreground font-mono text-xs",
                    dim(row),
                  )}
                  data-testid="account-hint"
                >
                  ...{row.account.hint}
                </span>
              ) : null,
          },
          origin: {
            label: tr("accounts.table.origin"),
            cell: (row) => {
              if (row.rowKind === "host") {
                return (
                  <Badge variant="outline" className={dim(row)}>
                    {tr("accounts.origin.host", { args: [row.hostSlug] })}
                  </Badge>
                );
              }
              const { account } = row;
              return account.isHome ? (
                <span className={cn("flex items-center gap-2", dim(row))}>
                  <Badge variant="secondary">
                    {tr("accounts.origin.home")}
                  </Badge>
                  {(account.lentTo?.length ?? 0) > 0 && (
                    <span className="text-muted-foreground truncate text-xs">
                      {tr("accounts.lentTo", {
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
                  {tr("accounts.origin.lent", {
                    args: [account.home.title],
                  })}
                </Badge>
              );
            },
          },
          expiresAt: {
            label: tr("accounts.table.expires"),
            cell: (row) =>
              row.rowKind === "account" && row.account.expiresAt ? (
                <TimeAgo
                  value={row.account.expiresAt}
                  className={cn("text-muted-foreground text-xs", dim(row))}
                />
              ) : null,
          },
          lastVerifiedAt: {
            label: tr("accounts.table.lastVerified"),
            cell: (row) =>
              row.rowKind === "account" && row.account.lastVerifiedAt ? (
                <TimeAgo
                  value={row.account.lastVerifiedAt}
                  className={cn("text-muted-foreground text-xs", dim(row))}
                />
              ) : null,
          },
          lastUsedAt: {
            label: tr("accounts.table.lastUsed"),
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
                    {tr("accounts.neverUsed")}
                  </span>
                )
              ) : null,
          },
        }}
      />

      {adding && (
        <ProjectSettingsAccountAddDialog
          open
          onOpenChange={setAdding}
          projectId={project.id}
          onAdded={() => {
            void list.refetch();
            void agents.refetch();
          }}
        />
      )}

      {rotating && (
        <ProjectSettingsAccountRotateDialog
          open
          onOpenChange={(next) => !next && setRotating(undefined)}
          projectId={project.id}
          account={rotating}
          onRotated={() => void list.refetch()}
        />
      )}

      {lending && (
        <ProjectSettingsAccountLendDialog
          open
          onOpenChange={(next) => !next && setLending(undefined)}
          projectId={project.id}
          account={lending.account}
          mode={lending.mode}
          onDone={() => {
            void list.refetch();
            void agents.refetch();
          }}
        />
      )}
    </div>
  );
};

/**
 * The origin filter's values: the project's own account, one it lends out
 * (its own too), one lent to it.
 */
type AccountOrigin = "home" | "lentOut" | "lentIn";

type AccountTableRow =
  | {
      rowKind: "account";
      id: string;
      name: string;
      account: AccountResource;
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

export default ProjectSettingsAccountsPage;
