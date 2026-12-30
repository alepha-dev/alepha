import {
  Badge,
  cn,
  textLinkUnderlineClassName,
  TimeAgo,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDialog,
  useOptimisticWrite,
} from "@alepha/ui";
import {
  type BulkAction,
  DataTable,
  type DataTableFilterFields,
  type DataTablePreset,
  type RowActionContext,
  type RowActionEntry,
} from "@alepha/ui/table";
import type { HostJobController } from "@lore/core/api";
import type { PromptResource } from "@lore/core/schemas";
import { currentProjectAtom, jobHref, useRank } from "@lore/core/web";
import { z } from "alepha";
import { useClient, useQuery, useQueryClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Boxes,
  Clock,
  Copy,
  FolderGit2,
  Package,
  Pin as PinIcon,
  ToggleRight,
  Eye,
  ListChecks,
  Pin,
  Power,
  PowerOff,
  Pencil,
  Play,
  Plus,
  Sparkles,
  Trash2,
  UserPen,
  Zap,
} from "lucide-react";
import { useState } from "react";

import type { PromptController } from "../../../../api/controllers/PromptController.ts";
import type { PromptTitle } from "../../../../api/schemas/promptTitleSchema.ts";
import JobStatusBadge from "../host-jobs/JobStatusBadge.tsx";
import {
  PROMPT_HOSTS_STALE_TIME,
  PROMPT_LIST_STALE_TIME,
} from "../promptQueryOptions.ts";
import PromptEditorDialog from "../run/PromptEditorDialog.tsx";
import PromptPinsDialog from "../run/PromptPinsDialog.tsx";
import PromptRunDialog from "../run/PromptRunDialog.tsx";
import PromptTriggerDialog from "../run/PromptTriggerDialog.tsx";
import { usePromptActions } from "../run/usePromptActions.ts";

type Open =
  | {
      kind: "copy" | "run" | "trigger" | "pins";
      prompt: PromptResource;
    }
  | {
      kind: "editor";
      mode: "create" | "duplicate" | "edit";
      prompt?: PromptResource;
    };

/**
 * Settings > Prompts, its Prompts tab (#E174, #Q4280): the built-ins, then
 * the project's custom prompts. Every member reads and copies; `prompt:
 * manage` writes and sets triggers; Run is offered with a ready
 * Agent host only, and needs the prompt's own permission (the server says).
 *
 * A write changes its row in place (#Q4301), as on Quests and Epics, and
 * never refetches the list, which blanked the table. The switch, the pins,
 * and a delete are optimistic: the screen changes in the click's
 * frame, the request leaves, and a refusal puts it back. A trigger or an
 * editor save waits for the server, which checks it and answers the row
 * drawn in its place; its dialog stays open on a refusal, on the field.
 */
const ProjectSettingsPromptsPage = () => {
  const { tr } = useI18n();
  const { can } = useRank();
  const api = useClient<PromptController>();
  const jobsApi = useClient<HostJobController>();
  const dialog = useDialog();
  // Core's own settings page; typed for it from here.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const [open, setOpen] = useState<Open | undefined>();
  const manage = can("prompt:manage");
  const projectId = project?.id;
  const slug = project?.slug ?? String(projectId ?? "");
  const key = ["project-prompts", projectId];
  const { copy, run } = usePromptActions(projectId, slug);

  const list = useQuery(
    {
      enabled: projectId !== undefined,
      key,
      staleTime: PROMPT_LIST_STALE_TIME,
      handler: () =>
        api.listPrompts({ params: { projectId: projectId as number } }),
      // Anything that still invalidates the list (a copy, a run, another
      // tab's write) refetches under the rows on screen, never a blank.
      keepPreviousData: true,
    },
    [api, projectId],
  );
  const hosts = useQuery(
    {
      enabled: projectId !== undefined && can("machine:read"),
      key: ["prompt-hosts", projectId],
      staleTime: PROMPT_HOSTS_STALE_TIME,
      handler: () =>
        api.listPromptHosts({ params: { projectId: projectId as number } }),
      onError: () => {},
    },
    [api, projectId],
  );
  const jobs = useQuery(
    {
      enabled: projectId !== undefined && can("machine:read"),
      key: ["project-jobs", projectId],
      handler: () =>
        jobsApi.listProjectJobs({
          params: { projectId: projectId as number },
          // Brief (#Q5889): the table draws neither the prompt nor the reply.
          query: { limit: 200, brief: true },
        }),
      onError: () => {},
    },
    [jobsApi, projectId],
  );
  const statusOf = new Map(
    (jobs.data?.items ?? []).map((job) => [job.id, job.status]),
  );
  const ready = (hosts.data?.hosts ?? []).length > 0;

  const queries = useQueryClient();
  const optimistic = useOptimisticWrite();
  type List = NonNullable<typeof list.data>;
  const edit = (change: (list: List) => List) =>
    queries.setData<List | undefined>(key, (previous) =>
      previous ? change(previous) : previous,
    );
  const titlesKey = ["project-prompts", projectId, "titles"];
  const toTitle = (row: PromptResource): PromptTitle => ({
    name: row.name,
    title: row.title,
    args: row.args,
    pins: row.pins,
    permission: row.permission,
    ...(row.host ? { host: row.host } : {}),
    ...(row.agent ? { agent: row.agent } : {}),
    ...(row.agentAccount ? { agentAccount: row.agentAccount } : {}),
  });
  const editTitles = (
    change: (list: { items: PromptTitle[] }) => { items: PromptTitle[] },
  ) =>
    queries.setData<{ items: PromptTitle[] } | undefined>(
      titlesKey,
      (previous) => (previous ? change(previous) : previous),
    );
  /**
   * Draw a row as the server answered it, or append it when it is new
   * (a duplicate, a new prompt). Keeps the light titles cache in sync too.
   */
  const put = (row: PromptResource) => {
    edit((it) => ({
      ...it,
      items: it.items.some((item) => item.name === row.name)
        ? it.items.map((item) => (item.name === row.name ? row : item))
        : [...it.items, row],
    }));
    const summary = toTitle(row);
    editTitles((it) => ({
      items: it.items.some((item) => item.name === summary.name)
        ? it.items.map((item) => (item.name === summary.name ? summary : item))
        : [...it.items, summary],
    }));
  };
  /**
   * An optimistic change to one row: drawn now, sent at once, put back as
   * it was when the server refuses it, and replaced by the server's row
   * when it agrees.
   */
  const patch = (
    row: PromptResource,
    change: Partial<PromptResource>,
    body: { enabled?: boolean; pins?: string[] },
  ) => {
    if (projectId === undefined) return;
    void optimistic.run({
      apply: () => {
        put({ ...row, ...change });
        return () => put(row);
      },
      commit: async () =>
        put(
          await api.updatePrompt({
            params: { projectId, name: row.name },
            body,
          }),
        ),
    });
  };
  const remove = async (
    row: PromptResource,
    ctx: RowActionContext<PromptResource>,
  ) => {
    if (projectId === undefined) return;
    const sure = await dialog.confirm({
      title: tr("prompts.delete.title", { args: [row.title] }),
      description: tr("prompts.delete.description"),
      destructive: true,
    });
    if (!sure) return;
    void optimistic.run({
      // The row plays its exit at once; it leaves the list once the server
      // agreed, and comes back when it refuses.
      apply: () => ctx.optimistic.remove(row),
      commit: () => api.deletePrompt({ params: { projectId, name: row.name } }),
      onCommitted: () => {
        edit((it) => ({
          ...it,
          items: it.items.filter((item) => item.name !== row.name),
        }));
        editTitles((it) => ({
          items: it.items.filter((item) => item.name !== row.name),
        }));
      },
    });
  };
  const busy = copy.loading;

  /**
   * The selected prompts a bulk switch applies to: those with a trigger, in
   * the other state. A manual prompt has nothing to turn on or off.
   */
  const switchable = (rows: PromptResource[], enabled: boolean) =>
    rows.filter((row) => row.on !== "manual" && row.enabled !== enabled);
  // Enable and Disable trigger on the checked rows (#Q4358), each row
  // written as its own menu's switch is: drawn at once, put back on a
  // refusal.
  const bulkActions: BulkAction<PromptResource>[] = manage
    ? ([true, false] as const).map((enabled) => ({
        icon: enabled ? Power : PowerOff,
        label: tr(
          enabled ? "prompts.trigger.enable" : "prompts.trigger.disable",
        ),
        visible: (rows: PromptResource[]) =>
          switchable(rows, enabled).length > 0,
        count: (rows: PromptResource[]) => switchable(rows, enabled).length,
        onClick: (rows: PromptResource[], ctx) => {
          for (const row of switchable(rows, enabled)) {
            patch(row, { enabled }, { enabled });
          }
          ctx.clearSelection();
        },
      }))
    : [];

  const startCopy = (prompt: PromptResource) => {
    if (prompt.args.every((arg) => arg.type === "member" || arg.optional)) {
      void copy.run(prompt.name, {});
      return;
    }
    setOpen({ kind: "copy", prompt });
  };

  const rowActions = (
    row: PromptResource,
  ): RowActionEntry<PromptResource>[] => [
    {
      icon: Copy,
      label: tr("prompts.copy"),
      disabled: () => busy,
      onClick: () => startCopy(row),
    },
    ...(ready
      ? [
          {
            icon: Play,
            label: tr("prompts.run"),
            disabled: () => busy,
            onClick: () => setOpen({ kind: "run", prompt: row }),
          },
        ]
      : []),
    {
      icon: Eye,
      label: tr("prompts.view"),
      // Its own page (#Q4326), where the View dialog was.
      onClick: () =>
        void router.push("projectPrompt", {
          params: { projectSlug: slug, name: row.name },
        }),
    },
    ...(can("machine:read")
      ? [
          {
            // Every run of this prompt: the Jobs tab, filtered on it.
            icon: ListChecks,
            label: tr("prompts.jobs"),
            onClick: () =>
              void router.push("projectSettingsPromptJobs", {
                params: { projectSlug: slug },
                query: { prompt: row.name },
              }),
          },
        ]
      : []),
    ...(manage
      ? [
          {
            icon: Sparkles,
            label: tr("prompts.duplicate"),
            onClick: () =>
              setOpen({ kind: "editor", mode: "duplicate", prompt: row }),
          },
          {
            icon: Pin,
            label: tr("prompts.pin"),
            onClick: () => setOpen({ kind: "pins", prompt: row }),
          },
          {
            icon: Clock,
            label: tr("prompts.trigger"),
            onClick: () => setOpen({ kind: "trigger", prompt: row }),
          },
          // A trigger's switch, where the Enabled column was (#Q4327): a
          // manual prompt has nothing to turn off.
          ...(row.on === "manual"
            ? []
            : [
                {
                  icon: row.enabled ? PowerOff : Power,
                  label: tr(
                    row.enabled
                      ? "prompts.trigger.disable"
                      : "prompts.trigger.enable",
                  ),
                  disabled: () => busy,
                  onClick: () =>
                    patch(
                      row,
                      { enabled: !row.enabled },
                      { enabled: !row.enabled },
                    ),
                },
              ]),
          // A built-in's source is set on its page's Settings tab (#Q4409):
          // its words are Lore's, so it has nothing else to edit.
          ...(row.builtin
            ? []
            : [
                {
                  icon: Pencil,
                  label: tr("prompts.edit"),
                  onClick: () =>
                    setOpen({ kind: "editor", mode: "edit", prompt: row }),
                },
                {
                  icon: Trash2,
                  label: tr("prompts.delete"),
                  disabled: () => busy,
                  onClick: (_item: PromptResource, ctx: RowActionContext) =>
                    void remove(row, ctx as RowActionContext<PromptResource>),
                },
              ]),
        ]
      : []),
  ];

  const pages = list.data?.pages ?? [];
  const prompts = list.data?.items ?? [];
  const argTypes = [
    ...new Set(prompts.flatMap((it) => it.args.map((arg) => arg.type))),
  ].sort((a, b) => a.localeCompare(b));
  // What narrows the list (#Q4357), each clear label naming what it clears.
  const filterFields = {
    kind: {
      schema: z.enum(["builtin", "custom"]),
      label: tr("prompts.filter.kind"),
      icon: Package,
      items: [
        { value: "builtin", label: tr("prompts.filter.kind.builtin") },
        { value: "custom", label: tr("prompts.filter.kind.custom") },
      ],
      control: { clearLabel: tr("prompts.filter.allKinds") },
    },
    trigger: {
      schema: z.enum(["manual", "event", "schedule"]),
      label: tr("prompts.table.trigger"),
      icon: Clock,
      items: [
        { value: "manual", label: tr("prompts.trigger.manual") },
        { value: "event", label: tr("prompts.filter.trigger.event") },
        { value: "schedule", label: tr("prompts.filter.trigger.schedule") },
      ],
      control: { clearLabel: tr("prompts.filter.allTriggers") },
    },
    source: {
      schema: z.enum(["none", "read", "write"]),
      label: tr("prompts.source"),
      icon: FolderGit2,
      items: (["none", "read", "write"] as const).map((value) => ({
        value,
        label: tr(`prompts.source.${value}`),
      })),
      control: { clearLabel: tr("prompts.filter.allSources") },
    },
    state: {
      schema: z.enum(["on", "off"]),
      label: tr("prompts.filter.state"),
      icon: ToggleRight,
      items: [
        { value: "on", label: tr("prompts.filter.state.on") },
        { value: "off", label: tr("prompts.filter.state.off") },
      ],
      control: { clearLabel: tr("prompts.filter.allStates") },
    },
    arg: {
      schema: z.text({ maxLength: 32 }),
      label: tr("prompts.table.args"),
      icon: Boxes,
      items: argTypes.map((value) => ({
        value,
        label: tr(`prompts.arg.${value}`, { default: value }),
      })),
      control: { clearLabel: tr("prompts.filter.allArgs") },
    },
    pinned: {
      schema: z.enum(["yes", "no"]),
      label: tr("prompts.table.pins"),
      icon: PinIcon,
      items: [
        { value: "yes", label: tr("prompts.filter.pinned.yes") },
        { value: "no", label: tr("prompts.filter.pinned.no") },
      ],
      control: { clearLabel: tr("prompts.filter.allPins") },
    },
  } satisfies DataTableFilterFields;
  // The rail (#Q6570). Scheduled and Event keep `state: "on"`: they list
  // what will run, and a trigger turned off does not.
  const presets: DataTablePreset<typeof filterFields>[] = [
    {
      key: "scheduled",
      label: tr("prompts.preset.scheduled"),
      hint: tr("prompts.preset.scheduled.hint"),
      icon: Clock,
      values: { trigger: "schedule", state: "on" },
    },
    {
      key: "event",
      label: tr("prompts.preset.event"),
      hint: tr("prompts.preset.event.hint"),
      icon: Zap,
      values: { trigger: "event", state: "on" },
    },
    {
      key: "custom",
      label: tr("prompts.preset.custom"),
      hint: tr("prompts.preset.custom.hint"),
      icon: UserPen,
      values: { kind: "custom" },
    },
  ];
  /**
   * The kinds of trigger an `on` word holds: `manual`, or any of an
   * `event:` part and a schedule part (`hourly`, `6h`, `daily@3`, ...).
   */
  const triggerKinds = (on: string): string[] => {
    if (on === "manual") return ["manual"];
    const parts = triggerParts(on);
    return [
      ...(parts.events.length ? ["event"] : []),
      ...(parts.schedule ? ["schedule"] : []),
    ];
  };
  /**
   * An `on` word split as the server reads it: the event keys after
   * `event:` (the keys that follow it, comma separated, are events too) and
   * the schedule part.
   */
  const triggerParts = (on: string) => {
    const events: string[] = [];
    let schedule: string | undefined;
    let inEvents = false;
    for (const raw of on.split(",")) {
      const part = raw.trim();
      if (!part) continue;
      if (part.startsWith("event:")) {
        inEvents = true;
        events.push(part.slice("event:".length).trim());
      } else if (inEvents && !/^(hourly|6h|daily@|weekly@)/.test(part)) {
        events.push(part);
      } else {
        inEvents = false;
        schedule = part;
      }
    }
    return { events: events.filter(Boolean), schedule };
  };
  /**
   * The Trigger cell's short form (#Q4411): the first event and how many
   * more, then the schedule, so the column stays narrow; the full word is in
   * the cell's tooltip.
   */
  const triggerSummary = (on: string): string => {
    const parts = triggerParts(on);
    const [first, ...rest] = parts.events;
    return [
      first ? `${first}${rest.length ? ` +${rest.length}` : ""}` : undefined,
      parts.schedule,
    ]
      .filter(Boolean)
      .join(" · ");
  };

  if (!project) return null;

  return (
    <div className="-m-4 flex min-h-0 flex-1 flex-col gap-4 md:-m-6">
      <DataTable<PromptResource, typeof filterFields>
        // A table reads its stored filters once, at mount: another project is
        // another table, or it would keep this one's.
        key={project.id}
        persistenceKey={`lore.prompts.${project.id}`}
        className="min-h-0 flex-1"
        flat
        data={prompts}
        query={list}
        rowKey={(row) => row.name}
        defaultSize={100}
        actions={[
          {
            icon: Plus,
            label: tr("prompts.new"),
            disabled: !manage,
            onClick: () => setOpen({ kind: "editor", mode: "create" }),
          },
        ]}
        rowActions={rowActions}
        bulkActions={bulkActions}
        filters={{
          fields: filterFields,
          presets: {
            items: presets,
            all: {
              label: tr("prompts.preset.all"),
              hint: tr("prompts.preset.all.hint"),
            },
          },
        }}
        filter={(row, values) => {
          const triggered = row.on !== "manual";
          return (
            (!values.kind || (values.kind === "builtin") === row.builtin) &&
            (!values.trigger ||
              triggerKinds(row.on).includes(values.trigger)) &&
            (!values.source || row.source === values.source) &&
            (!values.state ||
              (triggered && (values.state === "on") === row.enabled)) &&
            (!values.arg || row.args.some((arg) => arg.type === values.arg)) &&
            (!values.pinned ||
              (values.pinned === "yes") === row.pins.length > 0)
          );
        }}
        columns={{
          name: {
            label: tr("prompts.table.prompt"),
            mobile: "title",
            cell: (row) => (
              <span className="flex flex-col">
                <span className="flex items-center gap-2 font-medium">
                  <Link
                    href={`/${slug}/prompts/${row.name}`}
                    className={cn(textLinkUnderlineClassName)}
                    data-testid="prompt-title"
                  >
                    {row.title}
                  </Link>
                  {row.builtin && (
                    <Badge variant="secondary">{tr("prompts.builtin")}</Badge>
                  )}
                </span>
                <span className="text-muted-foreground font-mono text-xs">
                  {row.name}
                </span>
              </span>
            ),
          },
          args: {
            label: tr("prompts.table.args"),
            mobile: "badge",
            // Values as tags, an absence muted (#Q4357): the row reads at a
            // glance, where raw text read as one grey run.
            cell: (row) =>
              row.args.length ? (
                <span
                  className="flex flex-wrap gap-1"
                  data-testid="prompt-args-cell"
                >
                  {row.args.map((arg) => (
                    <Badge key={arg.name} variant="outline">
                      {tr(`prompts.arg.${arg.type}`)}
                    </Badge>
                  ))}
                </span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {tr("prompts.args.none")}
                </span>
              ),
          },
          source: {
            label: tr("prompts.source"),
            mobile: "badge",
            cell: (row) =>
              row.source === "none" ? (
                <span
                  className="text-muted-foreground text-xs"
                  data-testid="prompt-source-cell"
                >
                  {tr("prompts.source.none")}
                </span>
              ) : (
                <Badge
                  variant="tint"
                  tone={row.source === "write" ? "amber" : "blue"}
                  data-testid="prompt-source-cell"
                >
                  {tr(`prompts.source.${row.source}`)}
                </Badge>
              ),
          },
          on: {
            label: tr("prompts.table.trigger"),
            mobile: "meta",
            cell: (row) => {
              const off = row.on !== "manual" && !row.enabled;
              const cell = (
                <span
                  className={cn(
                    "inline-flex max-w-56 items-center gap-1 text-xs whitespace-nowrap",
                    (row.on === "manual" || off) && "text-muted-foreground",
                  )}
                  data-testid="prompt-on"
                  data-enabled={row.on === "manual" ? undefined : row.enabled}
                >
                  {row.on === "manual" ? (
                    tr("prompts.trigger.manual")
                  ) : (
                    <span
                      className="truncate font-mono font-medium"
                      data-testid="prompt-on-summary"
                    >
                      {triggerSummary(row.on)}
                    </span>
                  )}
                  {row.check?.map((it) => (
                    <Badge
                      key={it}
                      variant="tint"
                      tone="neutral"
                      className="shrink-0 px-1.5 py-0 text-[10px] leading-4 font-normal"
                      data-testid="prompt-on-check"
                    >
                      {it}
                    </Badge>
                  ))}
                  {off && (
                    <span className="shrink-0">{`· ${tr("prompts.trigger.off")}`}</span>
                  )}
                </span>
              );
              // The whole trigger and its checks on hover (#Q4411): the
              // cell keeps only a summary.
              return row.on === "manual" && !row.check?.length ? (
                cell
              ) : (
                <Tooltip>
                  <TooltipTrigger render={cell} />
                  <TooltipContent data-testid="prompt-on-full">
                    <span className="font-mono">{row.on}</span>
                    {row.check?.length
                      ? ` · ${tr("prompts.trigger.checks", { args: [row.check.join(", ")] })}`
                      : ""}
                  </TooltipContent>
                </Tooltip>
              );
            },
          },
          pins: {
            label: tr("prompts.table.pins"),
            cell: (row) => {
              // A page the project does not offer is left out.
              const pins = row.pins.flatMap(
                (key) => pages.find((it) => it.key === key) ?? [],
              );
              return (
                <span
                  className={cn(
                    "text-xs",
                    pins.length
                      ? "flex flex-wrap gap-1"
                      : "text-muted-foreground",
                  )}
                  data-testid="prompt-pins-cell"
                >
                  {pins.length
                    ? pins.map((it, index) => (
                        <Badge key={it.key} variant="secondary">
                          {tr(`prompts.page.${it.key}`, { default: it.label })}
                          {/* Read as a list by assistive tech and by copy. */}
                          {index < pins.length - 1 && (
                            <span className="sr-only">, </span>
                          )}
                        </Badge>
                      ))
                    : tr("prompts.pins.none")}
                </span>
              );
            },
          },
          lastRunAt: {
            label: tr("prompts.table.lastRun"),
            cell: (row) => {
              if (
                row.lastSkippedReason &&
                (row.lastSkippedAt ?? "") > (row.lastRunAt ?? "")
              ) {
                return (
                  <span className="text-muted-foreground text-xs">
                    {tr("prompts.skipped", { args: [row.lastSkippedReason] })}
                  </span>
                );
              }
              if (!row.lastJobId || !row.lastRunAt) {
                return (
                  <span className="text-muted-foreground text-xs">
                    {tr("prompts.never")}
                  </span>
                );
              }
              const status = statusOf.get(row.lastJobId);
              return (
                <span className="flex items-center gap-2">
                  {status && <JobStatusBadge status={status} />}
                  <Link
                    href={jobHref(slug, {
                      id: row.lastJobId,
                      sessionRoomId: row.lastJobSessionRoomId,
                    })}
                    className={cn(textLinkUnderlineClassName, "text-xs")}
                  >
                    <TimeAgo value={row.lastRunAt} />
                  </Link>
                </span>
              );
            },
          },
        }}
      />
      {/* What the table cannot say: a missing Agent host. The jobs' freeze
      lives on the Jobs tab (#Q4917). */}
      {!ready && can("machine:read") && (
        <p className="text-muted-foreground px-4 pb-4 text-xs md:px-6">
          <span data-testid="prompts-needs-host">
            {tr("prompts.needsHost")}{" "}
            <Link
              href={`/${slug}/settings/hosts`}
              className={textLinkUnderlineClassName}
            >
              {tr("project.settings.nav.hosts")}
            </Link>
          </span>
        </p>
      )}
      {projectId !== undefined &&
        (open?.kind === "copy" || open?.kind === "run") && (
          <PromptRunDialog
            open
            onOpenChange={(next) => !next && setOpen(undefined)}
            projectId={projectId}
            prompt={open.prompt}
            mode={open.kind}
            hosts={hosts.data?.hosts}
            agents={hosts.data?.agents}
            busy={copy.loading || run.loading}
            onSubmit={async (body) => {
              if (open.kind === "copy") {
                const done = await copy.run(open.prompt.name, body.args);
                if (done.ok && done.value) setOpen(undefined);
              } else {
                const done = await run.run(open.prompt.name, body);
                if (done.ok) setOpen(undefined);
              }
            }}
          />
        )}
      {open?.kind === "pins" && (
        <PromptPinsDialog
          open
          onOpenChange={(next) => !next && setOpen(undefined)}
          prompt={open.prompt}
          pages={pages}
          onSave={(pins) => patch(open.prompt, { pins }, { pins })}
        />
      )}
      {projectId !== undefined && open?.kind === "trigger" && (
        <PromptTriggerDialog
          open
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={projectId}
          prompt={open.prompt}
          onSaved={put}
        />
      )}
      {projectId !== undefined && open?.kind === "editor" && (
        <PromptEditorDialog
          open
          onOpenChange={(next) => !next && setOpen(undefined)}
          projectId={projectId}
          mode={open.mode}
          prompt={open.prompt}
          onSaved={put}
        />
      )}
    </div>
  );
};

export default ProjectSettingsPromptsPage;
