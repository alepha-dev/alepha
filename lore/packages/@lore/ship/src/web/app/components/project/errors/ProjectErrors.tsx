import {
  TimeAgo,
  useDialog,
  useToast,
  cn,
  textLinkUnderlineClassName,
} from "@alepha/ui";
import {
  type BulkActionContext,
  DataTable,
  type DataTableFilterFields,
  type DataTableFilterValues,
  type DataTablePreset,
} from "@alepha/ui/table";
import {
  currentProjectAtom,
  formatReference,
  LoreEmptyState,
  PinnedPromptsButton,
} from "@lore/core/web";
import { type Page, z } from "alepha";
import { useAction, useAlepha, useClient, useStore } from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  AppWindow,
  Bug,
  CheckCircle2,
  CircleDot,
  Gauge,
  ListTodo,
  Send,
  ShieldCheck,
  ShieldOff,
  ShieldQuestion,
  Trash2,
} from "lucide-react";
import { useState } from "react";

import type { ProjectErrorController } from "../../../../../api/controllers/ProjectErrorController.ts";
import { QUEST_STATUS_PREFIX } from "../../../../../api/schemas/projectErrorQuestStatus.ts";
import type { ProjectErrorResource } from "../../../../../api/schemas/projectErrorResourceSchema.ts";
import { projectErrorTrustedSchema } from "../../../../../api/schemas/projectErrorTrustedSchema.ts";
import { projectErrorTypeSchema } from "../../../../../api/schemas/projectErrorTypeSchema.ts";
import { currentErrorCountAtom } from "../../../atoms/currentErrorCountAtom.ts";
import ErrorLinkedLine from "./ErrorLinkedLine.tsx";
import ErrorSourceCell from "./ErrorSourceCell.tsx";
import ErrorTrustIcon from "./ErrorTrustIcon.tsx";
import ProjectErrorOriginBadge from "./ProjectErrorOriginBadge.tsx";
import ProjectErrorStatusBadge from "./ProjectErrorStatusBadge.tsx";
import { normalizeProjectErrorStatuses } from "./projectErrorStatusFilter.ts";
import ProjectErrorViolationBadge from "./ProjectErrorViolationBadge.tsx";
import { sigilNameParts } from "./sigilNameParts.ts";

/**
 * Owner-facing Errors inbox, built on {@link DataTable}.
 *
 * Filtering, sorting, and pagination run server-side through
 * `listProjectErrors` (#Q5536), keeping reads and responses bounded even when
 * a long-lived project holds thousands of resolved error groups.
 *
 * ⚠️ SECURITY: `name`, `message`, `stack` and `sourceUrl` are 100%
 * attacker-controlled. They are rendered ONLY via plain React text
 * interpolation (`{value}`) — React escapes it. NEVER MarkdownView /
 * dangerouslySetInnerHTML. See folio #12.
 */
const ProjectErrors = () => {
  const { tr } = useI18n();
  // Untyped on purpose: a forwarded error opens `projectQuest`, a Work page,
  // and Deploy's own program registers only Deploy's and core's routers.
  const router = useRouter<any>();
  const [project] = useStore(currentProjectAtom);
  const alepha = useAlepha();
  const projectErrorApi = useClient<ProjectErrorController>();
  const canTriage = projectErrorApi.resolveProjectError.can();
  const toaster = useToast();
  const dialog = useDialog();

  // Sigil options for the "filter by sigil" dropdown, hydrated from the list
  // response rather than from `SigilController.listSigils`: the filter needs
  // id + label, and that endpoint hands back the whole credential row
  // (token prefix, kinds, creator) for a dropdown. One request, one shape,
  // nothing extra on the wire.
  const [sigilOptions, setSigilOptions] = useState<
    { id: string; label: string }[]
  >([]);
  // The rail's badges (#Q6587), off the same response: the whole project's
  // counts, whatever the filters, so every refresh a verb asks for moves them.
  // Named by their project: the page stays mounted from one to the next.
  const [read, setRead] = useState<{
    projectId: number;
    open: number;
    untrusted: number;
  }>();
  const counts = read?.projectId === project?.id ? read : undefined;
  // Whether the filters hide open errors: one app's only, or resolved rows
  // only. An empty page there is "no match", the table's own state; anywhere
  // else it means no open error is left, which the companion says.
  const [narrowed, setNarrowed] = useState(false);

  // One `useAction` per triage verb (#E59, #Q2329). A refusal is the server's
  // sentence, toasted by the root `ActionErrorToaster`; follow-ups (the
  // refresh, the navigation) run inside the handler, so none follows a
  // failure.
  const deleteManyAction = useAction<
    [selected: ProjectErrorResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, selected, ctx) => {
        if (!project || selected.length === 0) return;
        const ok = await dialog.confirm({
          title: tr("errors.deleteSelectedConfirm", {
            args: [String(selected.length)],
          }),
          confirmLabel: tr("errors.action.delete"),
          cancelLabel: tr("common.cancel"),
          destructive: true,
        });
        if (!ok) return;
        const res = await projectErrorApi.deleteProjectErrors({
          params: { projectId: project.id },
          body: { ids: selected.map((b) => b.id) },
        });
        toaster.success(
          tr("errors.toast.deletedMany", {
            args: [String(res.deleted)],
          }),
        );
        ctx.clearSelection();
        ctx.refresh();
      },
    },
    [projectErrorApi, project, dialog, toaster, tr],
  );

  // Trust in bulk (#Q4881): the selection's open, untrusted groups, one
  // `error.trusted` each on the server; the rest are skipped there too.
  // Session only, like the row's Trust.
  const trustManyAction = useAction<
    [selected: ProjectErrorResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, selected, ctx) => {
        const ids = selected
          .filter((b) => b.status === "open" && !b.trustedAt)
          .map((b) => b.id);
        if (!project || ids.length === 0) return;
        const res = await projectErrorApi.trustProjectErrors({
          params: { projectId: project.id },
          body: { ids },
        });
        toaster.success(
          tr("errors.toast.trustedMany", { args: [String(res.trusted)] }),
        );
        ctx.clearSelection();
        ctx.refresh();
      },
    },
    [projectErrorApi, project, toaster, tr],
  );

  // The bulk twin of the row's Withdraw trust (#Q4255, #Q4881).
  const untrustManyAction = useAction<
    [selected: ProjectErrorResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, selected, ctx) => {
        const ids = selected.filter((b) => !!b.trustedAt).map((b) => b.id);
        if (!project || ids.length === 0) return;
        const res = await projectErrorApi.untrustProjectErrors({
          params: { projectId: project.id },
          body: { ids },
        });
        toaster.success(
          tr("errors.toast.untrustedMany", { args: [String(res.untrusted)] }),
        );
        ctx.clearSelection();
        ctx.refresh();
      },
    },
    [projectErrorApi, project, toaster, tr],
  );

  const resolveAction = useAction<
    [projectError: ProjectErrorResource, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, projectError, refresh) => {
        if (!project) return;
        await projectErrorApi.resolveProjectError({
          params: { projectId: project.id, errorId: projectError.id },
        });
        toaster.success(tr("errors.toast.resolved"));
        refresh();
      },
    },
    [projectErrorApi, project, toaster, tr],
  );

  // A member reads a group and trusts it, so an agent may read it too
  // (#Q4233). Only from a signed-in session: the server refuses any key.
  const trustAction = useAction<
    [projectError: ProjectErrorResource, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, projectError, refresh) => {
        if (!project) return;
        await projectErrorApi.trustProjectError({
          params: { projectId: project.id, errorId: projectError.id },
        });
        toaster.success(tr("errors.toast.trusted"));
        refresh();
      },
    },
    [projectErrorApi, project, toaster, tr],
  );

  // A member withdraws a group's trust (#Q4255), most often a server group
  // trusted on arrival whose message carries outside input. Session only too.
  const untrustAction = useAction<
    [projectError: ProjectErrorResource, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, projectError, refresh) => {
        if (!project) return;
        await projectErrorApi.untrustProjectError({
          params: { projectId: project.id, errorId: projectError.id },
        });
        toaster.success(tr("errors.toast.untrusted"));
        refresh();
      },
    },
    [projectErrorApi, project, toaster, tr],
  );

  const forwardAction = useAction<
    [projectError: ProjectErrorResource, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, projectError, refresh) => {
        if (!project) return;
        const res = await projectErrorApi.forwardProjectErrorToQuest({
          params: { projectId: project.id, errorId: projectError.id },
          body: {},
        });
        toaster.success(
          tr("errors.toast.forwarded", {
            args: [formatReference("quest", res.questShortId)],
          }),
        );
        refresh();
        void router.push("projectQuest", {
          params: {
            projectSlug: project.slug,
            shortId: String(res.questShortId),
          },
        });
      },
    },
    [projectErrorApi, project, router, toaster, tr],
  );

  const deleteAction = useAction<
    [projectError: ProjectErrorResource, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, projectError, refresh) => {
        if (!project) return;
        const ok = await dialog.confirm({
          title: tr("errors.deleteConfirm"),
          confirmLabel: tr("errors.action.delete"),
          cancelLabel: tr("common.cancel"),
          destructive: true,
        });
        if (!ok) return;
        await projectErrorApi.deleteProjectError({
          params: { projectId: project.id, errorId: projectError.id },
        });
        toaster.success(tr("errors.toast.deleted"));
        refresh();
      },
    },
    [projectErrorApi, project, dialog, toaster, tr],
  );

  // Page-wide: every triage control waits while any verb runs, since `run()`
  // drops a call made while its own is in flight.
  const busy =
    deleteManyAction.loading ||
    trustManyAction.loading ||
    untrustManyAction.loading ||
    resolveAction.loading ||
    trustAction.loading ||
    untrustAction.loading ||
    forwardAction.loading ||
    deleteAction.loading;

  // Where one error's page is (#E185): a row opens it, and so does the
  // line naming the error on the other side of its request.
  const errorHref = (id: number) =>
    router.path("projectError", {
      params: { projectSlug: project?.slug ?? "", errorId: String(id) },
    });

  /**
   * Filters are sent server-side to `listProjectErrors`; all are optional, and
   * the inbox has no search box.
   */
  const filterFields = {
    /**
     * An ARRAY, and empty means every status (feedback #2092).
     *
     * ⚠️ `all` left the ENUM, not just the dropdown. It was a value standing
     * in for the absence of a filter, which the convention expresses as an
     * empty selection - and while it was a state, `fetchProjectErrors` had to branch
     * on it as though an error could BE "all".
     *
     * The default is still `["open"]` (`initialValues` below), so the inbox
     * opens on the triage queue rather than on its whole history, and the
     * filter holding that value keeps it on the bar.
     */
    status: {
      schema: z.array(z.enum(["open", "resolved"])),
      label: tr("errors.filter.status"),
      icon: CircleDot,
      items: [
        { label: tr("errors.filter.open"), value: "open" },
        { label: tr("errors.filter.resolved"), value: "resolved" },
      ],
      control: {
        clearLabel: tr("errors.filter.allStatuses"),
      },
    },
    /**
     * Crashes or runtime rule violations (a row carrying `violation`).
     * Absent means both, like an absent app.
     */
    type: {
      schema: projectErrorTypeSchema,
      label: tr("errors.filter.type"),
      icon: Gauge,
      items: [
        { label: tr("errors.filter.crashes"), value: "crash" },
        { label: tr("errors.filter.violations"), value: "violation" },
      ],
      control: { clearLabel: tr("errors.filter.allTypes") },
    },
    /**
     * Trusted vs. awaiting-trust sources (#Q5585). Absent means both.
     */
    trusted: {
      schema: projectErrorTrustedSchema,
      label: tr("errors.filter.sources"),
      icon: ShieldCheck,
      items: [
        { label: tr("errors.filter.trusted"), value: "trusted" },
        { label: tr("errors.filter.untrusted"), value: "untrusted" },
      ],
      control: { clearLabel: tr("errors.filter.allSources") },
    },
    /**
     * Absent means every app, the same way an empty `status` means every
     * status. It carried a literal `"all"` until feedback #2098: the select
     * drew it as a row of its own, so "All sigils" sat in the list looking
     * like an app you could pick. The options are filled by the fetcher, so
     * the filter is hidden until there are some.
     */
    sigilId: {
      schema: z.string(),
      label: tr("errors.filter.sigil"),
      icon: AppWindow,
      items: sigilOptions.map((s) => ({ label: s.label, value: s.id })),
      hidden: sigilOptions.length === 0,
      control: { clearLabel: tr("errors.filter.allApps") },
    },
  } satisfies DataTableFilterFields;

  // The rail (#Q6587). A preset clears the app filter with the rest: its
  // badge counts the whole project, so its click lists the whole project.
  const presets: DataTablePreset<typeof filterFields>[] = [
    {
      key: "open",
      label: tr("errors.preset.open"),
      hint: tr("errors.preset.open.hint"),
      icon: CircleDot,
      count: counts?.open,
      values: { status: ["open"] },
    },
    {
      key: "untrusted",
      label: tr("errors.preset.untrusted"),
      hint: tr("errors.preset.untrusted.hint"),
      icon: ShieldQuestion,
      count: counts?.untrusted,
      tone: "danger",
      values: { status: ["open"], trusted: "untrusted" },
    },
    {
      key: "triage",
      label: tr("errors.preset.triage"),
      hint: tr("errors.preset.triage.hint"),
      icon: ListTodo,
      count: counts && counts.open - counts.untrusted,
      values: { status: ["open"], trusted: "trusted" },
    },
    {
      key: "crashes",
      label: tr("errors.preset.crashes"),
      hint: tr("errors.preset.crashes.hint"),
      icon: Bug,
      group: "type",
      values: { status: ["open"], type: "crash" },
    },
    {
      key: "violations",
      label: tr("errors.preset.violations"),
      hint: tr("errors.preset.violations.hint"),
      icon: Gauge,
      group: "type",
      values: { status: ["open"], type: "violation" },
    },
    {
      key: "resolved",
      label: tr("errors.preset.resolved"),
      hint: tr("errors.preset.resolved.hint"),
      icon: CheckCircle2,
      group: "closed",
      values: { status: ["resolved"] },
    },
  ];

  // Fetch one server-paginated slice, keep the sidebar badge and sigil filter
  // options in sync, and map directly to the `Page` shape DataTable consumes.
  const fetchProjectErrors = async ({
    page,
    size,
    sort,
    filters,
  }: {
    page: number;
    size: number;
    sort?: string;
    filters?: DataTableFilterValues<typeof filterFields>;
  }): Promise<Page<ProjectErrorResource>> => {
    if (!project) {
      return emptyPage(page, size);
    }
    const knownStatuses = normalizeProjectErrorStatuses(filters?.status ?? []);
    const stored = filters?.sigilId;
    // ⚠️ `"all"` is a value this filter no longer has, and it is still on the
    // machine of anyone who used the inbox before feedback #2098 - filters
    // persist per `persistenceKey`, and `reconcilePersistedFilters` reshapes
    // containers rather than values, so it arrives here untouched. Read as
    // absent: no error carries it, so the alternative is an empty table
    // under a trigger that says "All apps", which is the worst of both.
    const sigilId = stored && stored !== "all" ? stored : undefined;
    const type = filters?.type;
    const trusted = filters?.trusted;
    const apiSort =
      sort === "count" ||
      sort === "-count" ||
      sort === "lastSeenAt" ||
      sort === "-lastSeenAt"
        ? sort
        : undefined;
    const limit = Math.min(size, 100);
    const offset = page * limit;

    const res = await projectErrorApi.listProjectErrors({
      params: { projectId: project.id },
      query: {
        // An empty status selection means every status, forwarded (`quest:*`)
        // included; explicit choices narrow server-side via `status`.
        ...(knownStatuses.length > 0
          ? { status: knownStatuses }
          : { includeResolved: true }),
        ...(type ? { type } : {}),
        ...(trusted ? { trusted } : {}),
        ...(sigilId ? { sigilId } : {}),
        ...(apiSort ? { sort: apiSort } : {}),
        limit,
        offset,
      },
    });
    // Push the freshest open-count to the sidebar badge atom. Write-only:
    // this component never reads the badge, so it must NOT subscribe to it —
    // subscribing here (via useStore) re-rendered this component on every
    // fetch, which (with an inline `fetch` prop) span the table into an
    // infinite refetch loop. `store.set` updates the atom without subscribing.
    alepha.store.set(currentErrorCountAtom, { count: res.openCount });
    setSigilOptions(res.sigils);
    setRead({
      projectId: project.id,
      open: res.openCount,
      untrusted: res.awaitingTrust,
    });

    return {
      content: res.items,
      page: {
        number: page,
        size: limit,
        offset,
        numberOfElements: res.items.length,
        totalElements: res.total,
        totalPages: Math.max(1, Math.ceil(res.total / limit)),
        isEmpty: res.items.length === 0,
        isFirst: page === 0,
        isLast: !res.hasMore,
      },
    };
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DataTable<ProjectErrorResource, typeof filterFields>
        flat
        // A table reads its stored filters once, at mount: another project is
        // another table, or a preset lit here would stay lit there.
        key={project?.id}
        className="min-h-0 flex-1"
        persistenceKey={project ? `lor.errors.${project.id}` : "lor.errors"}
        defaultSort={{ field: "count", direction: "desc" }}
        // ⚠️ `empty` replaces the no-match state too, so it is passed only
        // while the view still holds every open error. No open error is good
        // news: the companion is `calm`.
        empty={
          narrowed ? undefined : (
            <LoreEmptyState
              mood="calm"
              title={tr("errors.empty.title")}
              description={tr("errors.empty.description")}
            />
          )
        }
        filters={{
          fields: filterFields,
          initialValues: { status: ["open"] },
          presets: {
            items: presets,
            all: {
              label: tr("errors.preset.all"),
              hint: tr("errors.preset.all.hint"),
            },
          },
          onChange: (values) => {
            const statuses = normalizeProjectErrorStatuses(values.status ?? []);
            // `"all"` is the sigil value an old stored filter may still
            // carry: read as absent, as the fetcher does.
            const oneApp = !!values.sigilId && values.sigilId !== "all";
            setNarrowed(
              oneApp ||
                !!values.type ||
                !!values.trusted ||
                (statuses.length > 0 && !statuses.includes("open")),
            );
          },
        }}
        // ⚠️ `toolbar`, not `actions`: the robot is a dropdown trigger
        // rather than a button that acts on click. It shows the prompts
        // pinned on the Error list (#Q4284).
        toolbar={<PinnedPromptsButton page="errors" size="icon-lg" />}
        fetch={fetchProjectErrors}
        // The bulk bar is triage too: a rank that may not resolve one error
        // may not delete twenty.
        bulkActions={
          !canTriage
            ? []
            : [
                {
                  icon: ShieldCheck,
                  label: tr("errors.action.trustSelected"),
                  // Offered while the selection holds a group it would
                  // trust (#Q4881), the count saying how many.
                  count: (selected) =>
                    selected.filter((b) => b.status === "open" && !b.trustedAt)
                      .length,
                  visible: (selected) =>
                    !busy &&
                    selected.some((b) => b.status === "open" && !b.trustedAt),
                  onClick: (selected, ctx) =>
                    void trustManyAction.run(selected, ctx),
                },
                {
                  icon: ShieldOff,
                  label: tr("errors.action.untrustSelected"),
                  count: (selected) =>
                    selected.filter((b) => !!b.trustedAt).length,
                  visible: (selected) =>
                    !busy && selected.some((b) => !!b.trustedAt),
                  onClick: (selected, ctx) =>
                    void untrustManyAction.run(selected, ctx),
                },
                {
                  icon: Trash2,
                  label: tr("errors.action.deleteSelected"),
                  destructive: true,
                  // Hidden while a triage verb runs: the bulk bar has no
                  // disabled state, and a second click would be dropped by
                  // `run()` without a word.
                  visible: () => !busy,
                  onClick: (selected, ctx) =>
                    void deleteManyAction.run(selected, ctx),
                },
              ]
        }
        columns={{
          error: {
            label: tr("errors.col.error"),
            mobile: "title",
            className: "max-w-[420px]",
            cell: (b) => (
              <div className="flex flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  {/* Attacker-controlled — plain text, escaped by React. The
                      name opens the error's own page, which replaced the
                      stack dialog (#E185). */}
                  <Link
                    href={errorHref(b.id)}
                    className="font-medium hover:underline"
                    data-testid="error-open"
                  >
                    {b.name}
                  </Link>
                  <ProjectErrorOriginBadge origin={b.origin} />
                  {b.violation && (
                    <ProjectErrorViolationBadge rule={b.violation.rule} />
                  )}
                  <ProjectErrorStatusBadge status={b.status} />
                  {(b.trustedAt || b.status === "open") && (
                    <ErrorTrustIcon
                      trusted={!!b.trustedAt}
                      trustedByName={b.trustedByName}
                      onArrival={!!b.trustedAt && !b.trustedBy}
                    />
                  )}
                </div>
                <p className="text-muted-foreground line-clamp-2 break-words">
                  {b.message}
                </p>
                {b.linkedError && (
                  <ErrorLinkedLine
                    label={tr(
                      b.linkedError.origin === "server"
                        ? "errors.linked.causedBy"
                        : "errors.linked.caused",
                      { args: [String(b.linkedError.id)] },
                    )}
                    href={errorHref(b.linkedError.id)}
                  />
                )}
              </div>
            ),
          },
          app: {
            label: tr("errors.col.app"),
            className: "max-w-[180px]",
            // The app that reported the error most recently, linked to its
            // page, named "lore/production" the way the filter lists it. A
            // error whose sigil was deleted keeps a null `sigilId`.
            cell: (b) => {
              const name = sigilOptions.find((s) => s.id === b.sigilId)?.label;
              const parts = name ? sigilNameParts(name) : undefined;
              if (!project || !parts) {
                return <span className="text-muted-foreground text-xs">-</span>;
              }
              return (
                <Link
                  href={router.path("app", {
                    params: {
                      projectSlug: project.slug,
                      app: parts.app,
                      env: parts.env,
                    },
                  })}
                  className={cn(
                    textLinkUnderlineClassName,
                    "hover:text-foreground block truncate",
                  )}
                >
                  {name}
                </Link>
              );
            },
          },
          page: {
            label: tr("errors.col.page"),
            className: "max-w-[260px]",
            // A link out for an http(s) page, text for a route pattern or a
            // job name (feedback #P2200); the scheme check lives in the cell.
            cell: (b) => <ErrorSourceCell sourceUrl={b.sourceUrl} />,
          },
          count: {
            label: tr("errors.col.count"),
            sortable: true,
            align: "right",
            cell: (b) => <span className="tabular-nums">{b.count}</span>,
          },
          lastSeenAt: {
            label: tr("errors.col.lastSeen"),
            sortable: true,
            mobile: "meta",
            // This column was the reference implementation - relative label,
            // exact date on hover - and `TimeAgo` is that pattern extracted.
            // Its own `title` went with the span: two titles means the outer
            // one never shows.
            cell: (b) => (
              <TimeAgo
                value={b.lastSeenAt}
                className="text-muted-foreground whitespace-nowrap"
              />
            ),
          },
        }}
        rowActions={(b) => {
          const triaged =
            b.status === "resolved" || b.status.startsWith(QUEST_STATUS_PREFIX);
          return [
            // ⚠️ Triage is `error:triage`. A rank without it reads the
            // inbox and the stack traces and is offered no verb - off the
            // ACTION, so nothing here repeats a permission string.
            ...(triaged || !canTriage
              ? []
              : [
                  ...(b.trustedAt
                    ? [
                        {
                          icon: ShieldOff,
                          label: tr("errors.action.untrust"),
                          disabled: () => busy,
                          onClick: (
                            projectError: ProjectErrorResource,
                            { refresh }: { refresh: () => void },
                          ) => void untrustAction.run(projectError, refresh),
                        },
                      ]
                    : [
                        {
                          icon: ShieldCheck,
                          label: tr("errors.action.trust"),
                          disabled: () => busy,
                          onClick: (
                            projectError: ProjectErrorResource,
                            { refresh }: { refresh: () => void },
                          ) => void trustAction.run(projectError, refresh),
                        },
                      ]),
                  {
                    icon: CheckCircle2,
                    label: tr("errors.action.resolve"),
                    disabled: () => busy,
                    onClick: (
                      projectError: ProjectErrorResource,
                      { refresh }: { refresh: () => void },
                    ) => void resolveAction.run(projectError, refresh),
                  },
                  {
                    icon: Send,
                    label: tr("errors.action.forward"),
                    disabled: () => busy,
                    onClick: (
                      projectError: ProjectErrorResource,
                      { refresh }: { refresh: () => void },
                    ) => void forwardAction.run(projectError, refresh),
                  },
                ]),
            ...(!canTriage
              ? []
              : [
                  {
                    icon: Trash2,
                    label: tr("errors.action.delete"),
                    destructive: true,
                    disabled: () => busy,
                    onClick: (
                      projectError: ProjectErrorResource,
                      { refresh }: { refresh: () => void },
                    ) => void deleteAction.run(projectError, refresh),
                  },
                ]),
          ];
        }}
      />
    </div>
  );
};

export default ProjectErrors;

/**
 * Empty `Page` returned before the project atom is hydrated.
 */
const emptyPage = (page: number, size: number): Page<ProjectErrorResource> => ({
  content: [],
  page: {
    number: page,
    size,
    offset: page * size,
    numberOfElements: 0,
    totalElements: 0,
    totalPages: 1,
    isEmpty: true,
    isFirst: page === 0,
    isLast: true,
  },
});
