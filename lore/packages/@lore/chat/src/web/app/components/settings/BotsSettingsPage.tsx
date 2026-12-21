import {
  Badge,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDialog,
  useToast,
} from "@alepha/ui";
import {
  DataTable,
  type DataTableFilterFields,
  type RowActionEntry,
} from "@alepha/ui/table";
import { agentSpecOf } from "@lore/core/schemas";
import {
  canInProject,
  currentProjectAtom,
  displayName,
  loreDocsUrl,
  useProjectUsers,
} from "@lore/core/web";
import { z } from "alepha";
import {
  useAction,
  useClient,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Bot,
  Brain,
  FolderGit2,
  KeyRound,
  RotateCcw,
  Settings2,
  Plus,
  Server,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { BotController } from "../../../../api/controllers/BotController.ts";
import {
  BOT_SOURCES,
  type BotResource,
} from "../../../../api/schemas/botResourceSchema.ts";
import BotAvatar from "../BotAvatar.tsx";
import BotCreateDialog from "./BotCreateDialog.tsx";
import { botPageId } from "./botPageId.ts";

/**
 * Settings > Members > Bots (#E170, #Q4199, #Q4935, #Q5262, #Q5502): the
 * project's bots in a full-width `DataTable`.
 *
 * Every rank that reads chat sees the list, the built-in `@lore` first when
 * AI is on; a row opens the bot's own page (#Q5863), where it is
 * configured. Creating, editing and deleting are `bot:manage`'s, hidden
 * without it (the server checks again); creating asks only a sprite and a
 * name, then opens the new bot's page. With AI off the agents are still
 * listed and edited, with one line saying none answers.
 */
const BotsSettingsPage = () => {
  const { tr } = useI18n();
  const toaster = useToast();
  const dialog = useDialog();
  const api = useClient<BotController>();
  const queries = useQueryClient();
  const [project] = useStore(currentProjectAtom);
  const users = useProjectUsers();
  const projectId = project?.id ?? 0;
  const canWrite = !!project && canInProject(project, "bot:manage");
  const [creating, setCreating] = useState(false);
  // This package's own pages, named at runtime.
  const router = useRouter<any>();
  // A bot is configured on its own page (#Q5863).
  const open = (agent: Pick<BotResource, "id" | "handle" | "builtin">) => {
    if (!project) return;
    void router.push("projectSettingsBot", {
      params: { projectSlug: project.slug, botId: botPageId(agent) },
    });
  };

  const { data, loading } = useQuery(
    {
      key: ["bots", projectId],
      enabled: projectId > 0,
      handler: () => api.listBots({ params: { projectId } }),
    },
    [api, projectId],
  );
  const agents = data?.items ?? [];
  const own = agents.filter((agent) => !agent.builtin);
  const refresh = () => queries.invalidate(["bots", projectId]);

  const remove = useAction<[agent: BotResource], void>(
    {
      handler: async (_context, agent) => {
        const confirmed = await dialog.confirm({
          title: tr("chat.bots.deleteTitle", { args: [agent.name] }),
          description: tr("chat.bots.deleteDescription"),
          confirmLabel: tr("chat.bots.deleteConfirm"),
          destructive: true,
        });
        if (!confirmed) return;
        await api.deleteBot({
          params: { projectId, botId: agent.id },
        });
        refresh();
        toaster.success(tr("chat.bots.deleted"));
      },
    },
    [api, projectId, dialog],
  );

  // Back to a built-in's defaults (#E240): its override is deleted.
  const reset = useAction<[agent: BotResource], void>(
    {
      handler: async (_context, agent) => {
        const confirmed = await dialog.confirm({
          title: tr("chat.bots.resetTitle", { args: [agent.name] }),
          description: tr("chat.bots.resetDescription"),
          confirmLabel: tr("chat.bots.resetConfirm"),
        });
        if (!confirmed) return;
        await api.resetBot({
          params: { projectId, botId: agent.handle },
        });
        refresh();
        toaster.success(tr("chat.bots.resetDone"));
      },
    },
    [api, projectId, dialog],
  );

  const toolCount = (agent: BotResource) => {
    const count = agent.tools?.length ?? 0;
    return count === 1
      ? tr("chat.bots.toolCount.one", { args: [String(count)] })
      : tr("chat.bots.toolCount.other", { args: [String(count)] });
  };

  const creatorOf = (agent: BotResource) => {
    const user = users.find((it) => it.id === agent.createdBy);
    return user ? displayName(user) : undefined;
  };

  const accountOf = (agent: BotResource) =>
    agent.agentAccountName ??
    (agent.agent
      ? `${agentSpecOf(agent.agent)?.name ?? agent.agent} (host)`
      : undefined);

  const hostOptions = [
    ...new Set(agents.map((it) => it.hostSlug).filter(Boolean) as string[]),
  ].sort();

  const accountOptions = [
    ...new Set(agents.map(accountOf).filter(Boolean) as string[]),
  ].sort();

  const fields = {
    search: {
      preset: "search",
      placeholder: tr("chat.bots.filter.search"),
    },
    kind: {
      schema: z.array(z.enum(["builtin", "custom"])),
      label: tr("chat.bots.filter.kind"),
      icon: Bot,
      items: [
        { value: "builtin", label: tr("chat.bots.filter.kind.builtin") },
        { value: "custom", label: tr("chat.bots.filter.kind.custom") },
      ],
    },
    source: {
      schema: z.array(z.enum(BOT_SOURCES)),
      label: tr("chat.bots.table.source"),
      icon: FolderGit2,
      column: "source",
      items: [
        { value: "read", label: tr("chat.bots.source.read") },
        { value: "none", label: tr("chat.bots.source.none") },
      ],
    },
    host: {
      schema: z.array(z.string()),
      label: tr("chat.bots.table.host"),
      icon: Server,
      column: "host",
      hidden: hostOptions.length === 0,
      items: hostOptions.map((slug) => ({ value: slug, label: slug })),
    },
    account: {
      schema: z.array(z.string()),
      label: tr("chat.bots.table.account"),
      icon: KeyRound,
      column: "account",
      hidden: accountOptions.length === 0,
      items: accountOptions.map((name) => ({ value: name, label: name })),
    },
  } satisfies DataTableFilterFields;

  const rowActions = (agent: BotResource): RowActionEntry<BotResource>[] => {
    if (!canWrite) return [];
    const busy = () => remove.loading || reset.loading;
    const edit: RowActionEntry<BotResource> = {
      icon: Settings2,
      label: tr("chat.bots.edit"),
      disabled: busy,
      onClick: () => open(agent),
    };
    // A built-in is edited and reset, never deleted (#E240).
    if (agent.builtin) {
      return [
        edit,
        ...(agent.overridden
          ? [
              {
                icon: RotateCcw,
                label: tr("chat.bots.reset"),
                disabled: busy,
                onClick: () => void reset.run(agent),
              },
            ]
          : []),
      ];
    }
    return [
      edit,
      {
        icon: Trash2,
        label: tr("chat.bots.delete"),
        destructive: true,
        disabled: busy,
        onClick: () => void remove.run(agent),
      },
    ];
  };

  const docsLink = (
    <a
      href={loreDocsUrl("project-bots")}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline-offset-2 hover:underline"
    >
      {tr("chat.bots.docs")}
    </a>
  );

  return (
    // Bleeds over the settings body's padding, matching Machines & Accounts.
    <div className="-m-4 flex min-h-0 flex-1 flex-col md:-m-6">
      {data && !data.enabled && (
        <p
          className="text-muted-foreground border-b px-4 py-2 text-xs md:px-6"
          data-testid="bots-ai-off"
        >
          {tr("chat.bots.aiOff")}
        </p>
      )}
      {data && own.length === 0 && agents.length > 0 && (
        <p
          className="text-muted-foreground border-b px-4 py-2 text-xs md:px-6"
          data-testid="bots-empty"
        >
          {tr("chat.bots.empty")} {docsLink}
        </p>
      )}

      <DataTable<BotResource, typeof fields>
        className="min-h-0 flex-1"
        flat
        data={agents}
        query={{ data: data ? agents : undefined, loading }}
        rowKey={(agent) => agent.id}
        defaultSize={100}
        filters={{ fields }}
        filter={(agent, values) => {
          const q = values.search?.trim().toLowerCase();
          if (q) {
            const haystack = [
              agent.name,
              agent.handle,
              `@${agent.handle}`,
              agent.hostSlug,
              accountOf(agent),
              agent.model,
            ]
              .filter(Boolean)
              .join(" ")
              .toLowerCase();
            if (!haystack.includes(q)) return false;
          }
          if (values.kind?.length) {
            const kind = agent.builtin ? "builtin" : "custom";
            if (!values.kind.includes(kind)) return false;
          }
          if (values.source?.length) {
            if (!agent.source || !values.source.includes(agent.source)) {
              return false;
            }
          }
          if (values.host?.length) {
            if (!agent.hostSlug || !values.host.includes(agent.hostSlug)) {
              return false;
            }
          }
          if (values.account?.length) {
            const acct = accountOf(agent);
            if (!acct || !values.account.includes(acct)) return false;
          }
          return true;
        }}
        noMatchState={{ title: tr("chat.bots.filter.noMatch") }}
        actions={
          canWrite
            ? [
                {
                  icon: Plus,
                  label: tr("chat.bots.create"),
                  primary: true,
                  onClick: () => setCreating(true),
                },
              ]
            : []
        }
        emptyState={{
          icon: Bot,
          title: tr("chat.bots.title"),
          description: (
            <span data-testid="bots-empty">
              {tr("chat.bots.empty")} {docsLink}
            </span>
          ),
        }}
        rowActions={canWrite ? rowActions : undefined}
        onRowClick={open}
        columns={{
          bot: {
            label: tr("chat.bots.table.bot"),
            sortable: true,
            sortValue: (agent) => agent.name,
            cell: (agent) => (
              <div
                className="flex min-w-0 items-center gap-2.5"
                data-testid="bot-row"
                data-handle={agent.handle}
              >
                <BotAvatar
                  name={agent.name}
                  sprite={agent.sprite}
                  builtin={agent.builtin ? agent.handle : undefined}
                />
                <div className="flex min-w-0 items-center gap-1.5">
                  {project ? (
                    // A real link, so the page opens in a new tab too; a
                    // plain click is the link's, not the row's as well.
                    // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- only stops the row's click; the link inside is the control
                    <span
                      className="min-w-0 truncate"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Link
                        href={`/${project.slug}/settings/bots/${botPageId(agent)}`}
                        className="text-sm font-medium hover:underline"
                        data-testid="bot-row-link"
                      >
                        {agent.name}
                      </Link>
                    </span>
                  ) : (
                    <span className="truncate text-sm font-medium">
                      {agent.name}
                    </span>
                  )}
                  {agent.builtin && (
                    <Badge variant="tint" tone="violet">
                      {tr("chat.bots.builtin")}
                    </Badge>
                  )}
                  {agent.builtin && agent.overridden && (
                    <Badge variant="outline" data-testid="bot-row-overridden">
                      {tr("chat.bots.overridden")}
                    </Badge>
                  )}
                </div>
              </div>
            ),
          },
          host: {
            label: tr("chat.bots.table.host"),
            sortable: true,
            sortValue: (agent) => agent.hostSlug ?? "",
            cell: (agent) =>
              agent.hostSlug ? (
                <span className="text-sm">{agent.hostSlug}</span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {tr("chat.bots.form.projectDefaultNone")}
                </span>
              ),
          },
          account: {
            label: tr("chat.bots.table.account"),
            sortable: true,
            sortValue: (agent) => accountOf(agent) ?? "",
            cell: (agent) => {
              const label = accountOf(agent);
              return label ? (
                <span className="text-sm">{label}</span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {tr("chat.bots.form.projectDefaultNone")}
                </span>
              );
            },
          },
          model: {
            label: tr("chat.bots.table.model"),
            sortable: true,
            sortValue: (agent) => agent.model ?? "",
            cell: (agent) =>
              agent.model ? (
                <span className="font-mono text-xs">{agent.model}</span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {tr("chat.bots.defaultModel")}
                </span>
              ),
          },
          source: {
            label: tr("chat.bots.table.source"),
            sortable: true,
            sortValue: (agent) => agent.source ?? "",
            cell: (agent) =>
              agent.source ? (
                <Badge
                  variant="tint"
                  tone={agent.source === "read" ? "blue" : "neutral"}
                >
                  {agent.source === "read"
                    ? tr("chat.bots.source.read")
                    : tr("chat.bots.source.none")}
                </Badge>
              ) : (
                <span className="text-muted-foreground text-xs">—</span>
              ),
          },
          tools: {
            label: tr("chat.bots.table.tools"),
            cell: (agent) => {
              const tools = agent.tools ?? [];
              if (tools.length === 0) {
                return (
                  <span className="text-muted-foreground text-xs">
                    {tr("chat.bots.form.toolsPlaceholder")}
                  </span>
                );
              }
              return (
                <Tooltip>
                  <TooltipTrigger
                    render={<Badge variant="outline">{toolCount(agent)}</Badge>}
                  />
                  <TooltipContent className="max-w-xs whitespace-normal">
                    {tools.join(", ")}
                  </TooltipContent>
                </Tooltip>
              );
            },
          },
          creator: {
            label: tr("chat.bots.table.creator"),
            sortable: true,
            sortValue: (agent) => creatorOf(agent) ?? "",
            cell: (agent) => {
              const name = creatorOf(agent);
              return name ? (
                <span className="text-sm">{name}</span>
              ) : (
                <span className="text-muted-foreground text-xs">—</span>
              );
            },
          },
          memory: {
            label: tr("chat.bots.table.memory"),
            cell: (agent) =>
              agent.memoryFolioShortId !== undefined && project ? (
                // Its own link: the row's click opens the bot's page.
                // oxlint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- only stops the row's click; the link inside is the control
                <span onClick={(event) => event.stopPropagation()}>
                  <Link
                    href={`/${project.slug}/folios/${agent.memoryFolioShortId}`}
                    className="text-muted-foreground hover:text-foreground inline-flex shrink-0 items-center gap-1 text-xs"
                    data-testid="bot-memory"
                  >
                    <Brain className="size-3.5" aria-hidden="true" />
                    {tr("chat.bots.memory")}
                  </Link>
                </span>
              ) : (
                <span className="text-muted-foreground text-xs">—</span>
              ),
          },
        }}
      />

      {creating && (
        <BotCreateDialog
          projectId={projectId}
          onClose={() => setCreating(false)}
          onCreated={(agent) => {
            setCreating(false);
            refresh();
            open(agent);
          }}
        />
      )}
    </div>
  );
};

export default BotsSettingsPage;
