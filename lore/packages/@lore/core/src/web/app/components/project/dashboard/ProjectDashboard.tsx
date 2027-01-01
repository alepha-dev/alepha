import { Skeleton, useDialog, useOptimisticWrite } from "@alepha/ui";
import {
  useAction,
  useAlepha,
  useClient,
  useInject,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import { useMemo, useRef, useState } from "react";

import type { ProjectDashboardController } from "../../../../../api/controllers/ProjectDashboardController.ts";
import type { DashboardCardResource } from "../../../../../api/schemas/dashboardCardResourceSchema.ts";
import { DashboardMetricCatalog } from "../../../../../api/schemas/DashboardMetricCatalog.ts";
import type { DashboardPreset } from "../../../../../api/schemas/DashboardPresetCatalog.ts";
import type { DashboardScope } from "../../../../../api/schemas/dashboardScopeSchema.ts";
import { currentProjectAtom } from "../../../atoms/currentProjectAtom.ts";
import { dashboardWindowAtom } from "../../../atoms/dashboardWindowAtom.ts";
import { projectDashboardAtom } from "../../../atoms/projectDashboardAtom.ts";
import { DashboardPickerRegistry } from "../../../registries/DashboardPickerRegistry.ts";
import DashboardCatalogue from "../../dashboard/DashboardCatalogue.tsx";
import { projectAnswers } from "../../dashboard/dashboardEligibility.ts";
import DashboardGrid from "../../dashboard/DashboardGrid.tsx";
import { useRank } from "../../shared/useRank.ts";
import { applyDashboardStreamEvent } from "./applyDashboardStreamEvent.ts";
import ProjectDashboardActivity from "./ProjectDashboardActivity.tsx";
import ProjectDashboardArchived from "./ProjectDashboardArchived.tsx";
import ProjectDashboardDormant from "./ProjectDashboardDormant.tsx";
import ProjectDashboardEmpty from "./ProjectDashboardEmpty.tsx";
import ProjectDashboardHeader from "./ProjectDashboardHeader.tsx";
import ProjectDashboardLoading from "./ProjectDashboardLoading.tsx";
import ProjectDashboardSelector from "./ProjectDashboardSelector.tsx";

export interface ProjectDashboardProps {
  /**
   * The dashboard slug the route named, `""` (or absent) for `/:project`,
   * the first. Handed down by both route loaders (#Q3300).
   */
  dashboardKey?: string;
}

/**
 * A project's board: where you land when you open the project.
 *
 * ## Everything visual is home's, unchanged
 *
 * `DashboardGrid`, `DashboardCard`, its value, footer and menu, the Add tile,
 * the catalogue and the filter step are all reused as they are. None of them
 * knows which board it is on; the two rules that differ reach them as props
 * (`boardProjectId` for the chip, `canEdit` for the affordances), which is why
 * this page is short.
 *
 * What does NOT come along is `DashboardRail`, `DashboardRailProject` and
 * `DashboardProjectsSection` - all three are about picking a project, and you
 * are inside one - and `DashboardHeader`, which greets the account by name
 * over what is a shared surface here.
 *
 * ## The seam is the fetch and the mutations
 *
 * Home talks to `/me/dashboard/...` and this talks to
 * `/projects/:projectId/dashboard/...`. That is the whole difference, so it is
 * the only thing extracted: the presentation is shared rather than branched.
 *
 * ## The board is usually EMPTY, and that shapes this page
 *
 * Nothing seeds a project board, so zero cards is the normal first render on
 * most projects and possibly forever on a Remember-only one. The empty state
 * is written as the ordinary case rather than as a fallback at the bottom.
 *
 * ## Several dashboards, one page (#E127, #Q3300)
 *
 * `/:project` and `/:project/dashboards/:dashboardSlug` both render this
 * page. The selector on the left of the header switches by navigating, and
 * every card write names the dashboard on screen; Reset to default exists on
 * the first only, the one dashboard with a default.
 *
 * ## One resolve, no polling
 *
 * The route loader fills the card list so the grid lays out with the right
 * tiles before a number exists; this resolves once on mount and after any
 * mutation. ⚠️ There is deliberately no interval anywhere: ten
 * auto-refreshing tiles is the exact shape of the QuestGraph incident (folio
 * #1057), 4,009 identical `/api/_batch` requests from one browser tab in 51
 * minutes.
 */
const ProjectDashboard = (props: ProjectDashboardProps) => {
  const { tr } = useI18n();
  const alepha = useAlepha();
  const router = useRouter();
  const dashboardKey = props.dashboardKey ?? "";
  const dialog = useDialog();
  const rank = useRank();
  const catalog = useInject(DashboardMetricCatalog);
  const boardApi = useClient<ProjectDashboardController>();
  const pickers = useInject(DashboardPickerRegistry).sources();

  const [project] = useStore(currentProjectAtom);
  const [board] = useStore(projectDashboardAtom);
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [editing, setEditing] = useState<DashboardCardResource | undefined>();
  /**
   * Edit mode as the reader set it, for the dashboard it was set on: another
   * dashboard opens out of it. See `editMode` below for what it gates.
   */
  const [editFor, setEditFor] = useState<string | undefined>();
  const editOn = editFor === dashboardKey;
  const setEditOn = (on: boolean | ((on: boolean) => boolean)) =>
    setEditFor((was) => {
      const next = typeof on === "function" ? on(was === dashboardKey) : on;
      return next ? dashboardKey : undefined;
    });

  const projectId = project?.id;
  /**
   * Whether the atom holds THIS board: this project's, and the dashboard
   * the route names. The atom outlives one page, so another project's or
   * another dashboard's list would otherwise paint for a frame on the way in.
   */
  const mine =
    board.projectId === projectId &&
    (board.dashboardKey ?? "") === dashboardKey;
  /**
   * ⚠️ **Never enforcement.** The server refuses the same writes whatever
   * this hides; what it buys is a board that does not advertise controls the
   * reader cannot use. `ProjectRankPresets.CONTRIBUTOR` does not carry
   * `project:update`, so this is the common case rather than the corner one.
   */
  const canEdit = rank.can("project:update");

  const metrics = useMemo(
    () => new Map(catalog.all().map((metric) => [metric.key, metric])),
    [catalog],
  );

  /**
   * Whether this project can answer any project-board metric at all.
   *
   * Read off the metric's own `needs` rather than by naming a capability, so
   * a metric added tomorrow is covered. All four are Work today, which is why
   * a Remember-only project has an empty board and no way to fill it - a
   * true state the empty state has to be able to say.
   */
  const hasOfferableMetric = useMemo(
    () =>
      catalog
        .on("project")
        .some(
          (metric) => !metric.notOffered && projectAnswers(metric, project),
        ),
    [catalog, project],
  );

  /**
   * The cards this atom holds, but only if they belong to the open board
   * (see {@link mine}).
   */
  const cards = mine ? board.cards : [];
  /**
   * The computed default board (#Q2652): not stored, so it has no card menu
   * and no drag of its own. Edit or Add card stores it first (#Q3675).
   */
  const computed = mine && !!board.computed;
  const values = mine ? board.values : undefined;
  const dashboards = mine ? (board.dashboards ?? []) : [];
  const dashboard = mine ? board.dashboard : undefined;
  /**
   * The project's first dashboard, the one with a default (#Q3300). An
   * unanswered read counts as the first: it is what `/:project` shows.
   */
  const first = dashboard?.first ?? true;

  /**
   * The dashboard every write names, read from the store at call time: the
   * first's row may have been created by the write before this one.
   */
  const onDashboard = () => {
    const held = alepha.store.get(projectDashboardAtom);
    return { dashboardId: held.dashboard?.id };
  };
  /**
   * Whether the board is being curated: the card menus (on hover, the way
   * Cloudflare's dashboards show them) and drag, and the tiles the reader
   * may not read (`noAccess`). Turned on by Edit or adding a card, off by
   * Save. The computed board is never in it: Edit stores it first, and edit
   * mode opens on the stored copy (#Q3675).
   */
  const editMode = editOn && canEdit && !computed;

  /**
   * The cards a reader sees: every card, one with nothing to show included,
   * which keeps its place and says so gently (#Q4402: a tile that vanished
   * left a hole in the grid). The one exception is `noAccess`, a card the
   * reader lacks the permission for, which only a curator sees. Before the
   * first resolve every card shows, as a skeleton.
   */
  const shown = useMemo(() => {
    if (editMode || !values) return cards;
    const hidden = new Set(
      values
        .filter((value) => value.empty === "noAccess")
        .map((value) => value.cardId),
    );
    return cards.filter((card) => !hidden.has(card.id));
  }, [cards, values, editMode]);

  /**
   * The board: its layout, then its values streamed in as each metric
   * resolves (#Q5144), so one slow metric holds its own tiles and never the
   * page (on a phone, the tiles under it too: see `DashboardGrid`). Stored cards, or the computed default when the project has none
   * (#Q2652), whose tiles arrive slot by slot.
   *
   * The layout is read here only when the route loader has not just laid
   * this board out (values still unread): after every mutation, a window
   * change, or a client-side navigation whose loader failed. A newer run
   * (a refetch, a project or dashboard change) aborts the stream in flight,
   * and every event is dropped once the store holds another board.
   *
   * ⚠️ Reads the store, never a dependency it writes: keying this on state
   * it sets is precisely how a loader turns into a request loop (folio #1057).
   * One stream per load, never an interval.
   */
  const loadAction = useAction<[], void>(
    {
      handler: async ({ signal }) => {
        // A run superseded before it began sends nothing (#Q5183): React's
        // dev double mount, or a project switched under it, aborts it at
        // once, and its `holds()` would read false and fetch the layout the
        // route already holds, for a board the next run reads anyway.
        if (!projectId || signal.aborted) return;
        const holds = () => {
          const held = alepha.store.get(projectDashboardAtom);
          return (
            !signal.aborted &&
            held.projectId === projectId &&
            (held.dashboardKey ?? "") === dashboardKey
          );
        };
        const query = {
          window: alepha.store.get(dashboardWindowAtom).days,
          dashboard: dashboardKey || undefined,
        };

        const laidOut = alepha.store.get(projectDashboardAtom);
        if (
          !holds() ||
          laidOut.values !== undefined ||
          laidOut.pendingSlots !== undefined
        ) {
          const layout = await boardApi.getProjectDashboard({
            params: { projectId },
            query: { ...query, values: "false" },
          });
          if (signal.aborted) return;
          const held = alepha.store.get(projectDashboardAtom);
          const same =
            held.projectId === projectId &&
            (held.dashboardKey ?? "") === dashboardKey;
          // A stored card keeps its number until the stream replaces it,
          // rather than flashing back to a skeleton after every edit.
          const ids = new Set(layout.cards.map((card) => card.id));
          const kept =
            same && !layout.computed
              ? held.values?.filter((value) => ids.has(value.cardId))
              : undefined;
          alepha.store.set(projectDashboardAtom, {
            projectId,
            dashboardKey,
            dashboard: layout.dashboard,
            dashboards: layout.dashboards,
            computed: layout.computed,
            dormantSince: layout.dormantSince,
            cards: layout.cards,
            values: kept,
            slots: undefined,
            pendingSlots: undefined,
            stagedCards: undefined,
            stagedValues: undefined,
            refreshedAt: same ? held.refreshedAt : undefined,
          });
        }

        const stream = await boardApi.streamProjectDashboardValues(
          { params: { projectId }, query },
          { request: { signal } },
        );
        for await (const event of stream) {
          if (!holds()) return;
          alepha.store.set(
            projectDashboardAtom,
            applyDashboardStreamEvent(
              alepha.store.get(projectDashboardAtom),
              event,
            ),
          );
        }
        // If the stream closes cleanly before a `done` event arrives, commit
        // any buffered decisions so the board never stays stuck in loading.
        if (holds()) {
          const held = alepha.store.get(projectDashboardAtom);
          if (
            held.stagedCards !== undefined ||
            (held.pendingSlots?.length ?? 0) > 0 ||
            (held.computed && held.values === undefined)
          ) {
            alepha.store.set(projectDashboardAtom, {
              ...held,
              cards: held.stagedCards ?? held.cards,
              values: held.stagedValues ?? held.values ?? [],
              slots: undefined,
              pendingSlots: undefined,
              stagedCards: undefined,
              stagedValues: undefined,
            });
          }
        }
      },
      // Quiet on purpose: a board that cannot load renders its empty state,
      // and error reporting still sees it. A tile the stream never reached
      // stops loading rather than staying a skeleton forever.
      onError: () => {
        if (!projectId) return;
        const held = alepha.store.get(projectDashboardAtom);
        const same =
          held.projectId === projectId &&
          (held.dashboardKey ?? "") === dashboardKey;
        const committedCards =
          same && held.stagedCards !== undefined
            ? held.stagedCards
            : same
              ? held.cards
              : [];
        const baseValues =
          same && held.stagedValues !== undefined
            ? held.stagedValues
            : same
              ? held.values
              : undefined;
        alepha.store.set(projectDashboardAtom, {
          ...(same ? held : {}),
          projectId,
          dashboardKey,
          computed: same ? held.computed : undefined,
          cards: committedCards,
          // Every card the stream never reached reads as failed.
          values: same
            ? committedCards.map(
                (card) =>
                  baseValues?.find((value) => value.cardId === card.id) ?? {
                    cardId: card.id,
                    ok: false,
                    detail: {},
                    scopeNames: [],
                  },
              )
            : [],
          pendingSlots: same && held.pendingSlots ? [] : undefined,
          stagedCards: undefined,
          stagedValues: undefined,
        });
      },
      // Never for an archived project: it has no board to load (#Q2662).
      runOnInit: !!projectId && !project?.archivedAt,
    },
    [alepha, boardApi, projectId, dashboardKey],
  );

  /**
   * What the scope and filter steps can offer, from the modules that own it
   * (`DashboardPickerRegistry`, #E75 #Q2624): Deploy's apps, Work's tags,
   * epics and releases. Fetched only when the panel opens: a board with no
   * app-scoped or tag-filtered card never needs either, and the project's
   * landing page must not pay for a picker nobody opened. Each source is a
   * hook, called once per render; the registry is frozen before the first,
   * so the loop below is the same length every time.
   */
  const pickerContext = {
    projectId,
    projectTitle: project?.title ?? "",
    open: catalogueOpen,
  };
  const apps = pickers.apps?.useApps(pickerContext) ?? [];
  const tags = pickers.tags?.useTags(pickerContext) ?? [];
  const subjects = pickers.subjects.map((picker) => ({
    picker,
    options: picker.useOptions(pickerContext),
  }));

  /**
   * Adopt a new card list and re-resolve it.
   *
   * Reads the base state out of the store rather than out of the render
   * closure: two mutations in quick succession would otherwise have the
   * second overwrite the first with a list it never saw.
   */
  const apply = (next: DashboardCardResource[]) => {
    if (!projectId) return;
    alepha.store.set(projectDashboardAtom, {
      ...alepha.store.get(projectDashboardAtom),
      projectId,
      dashboardKey,
      cards: next,
    });
    void loadAction.refetch();
  };

  /**
   * The STORED cards the store holds: none while it shows the computed board,
   * whose tiles are not rows and must never be written back as if they were.
   */
  const currentCards = () => {
    const held = alepha.store.get(projectDashboardAtom);
    return held.projectId === projectId &&
      (held.dashboardKey ?? "") === dashboardKey &&
      !held.computed
      ? held.cards
      : [];
  };

  const reorderAction = useAction<[ids: number[]], void>(
    {
      handler: async (_ctx, ids) => {
        if (!projectId) return;
        // Optimistic: the drop already moved the tile under the reader's
        // cursor, and putting it back for the length of a round-trip would
        // read as the drag having failed.
        const byId = new Map(currentCards().map((card) => [card.id, card]));
        const next = ids.map((id) => byId.get(id)!).filter(Boolean);
        alepha.store.set(projectDashboardAtom, {
          ...alepha.store.get(projectDashboardAtom),
          projectId,
          cards: next,
        });
        await boardApi.reorderProjectDashboardCards({
          params: { projectId },
          query: onDashboard(),
          body: { ids },
        });
      },
      // ⚠️ Deliberately quiet, and deliberately no rollback: a failed reorder
      // keeps the new order on screen until the next load, and does not
      // toast. A tile that jumped back after the drop would read as the drag
      // failing, and error reporting still sees the refusal.
      onError: () => {},
    },
    [alepha, boardApi, projectId],
  );

  const removeAction = useAction<[card: DashboardCardResource], void>(
    {
      handler: async (_ctx, card) => {
        if (!projectId) return;
        const confirmed = await dialog.confirm({
          title: tr("dashboard.card.delete.confirm"),
          description: tr("project.dashboard.card.delete.shared"),
          confirmLabel: tr("dashboard.card.delete"),
          destructive: true,
        });
        if (!confirmed) return;
        await boardApi.removeProjectDashboardCard({
          params: { projectId, cardId: card.id },
        });
        apply(currentCards().filter((it) => it.id !== card.id));
      },
    },
    [alepha, boardApi, dialog, projectId, tr],
  );

  const duplicateAction = useAction<[card: DashboardCardResource], void>(
    {
      handler: async (_ctx, card) => {
        if (!projectId) return;
        const made = await boardApi.addProjectDashboardCard({
          params: { projectId },
          query: onDashboard(),
          body: {
            metric: card.metric,
            scope: card.scope,
            filters: card.filters,
          },
        });
        apply([...currentCards(), made]);
      },
    },
    [alepha, boardApi, projectId],
  );

  const addAction = useAction<
    [
      input: {
        metric: string;
        scope: DashboardScope;
        filters: Record<string, unknown>;
      },
    ],
    void
  >(
    {
      handler: async (_ctx, input) => {
        if (!projectId) return;
        const made = await boardApi.addProjectDashboardCard({
          params: { projectId },
          query: onDashboard(),
          body: input,
        });
        setCatalogueOpen(false);
        apply([...currentCards(), made]);
        // Add card is offered outside edit mode too, and a card just added is
        // one the reader will want to place: edit mode turns on.
        setEditOn(true);
      },
    },
    [alepha, boardApi, projectId],
  );

  const updateAction = useAction<
    [
      card: DashboardCardResource,
      input: { scope: DashboardScope; filters: Record<string, unknown> },
    ],
    void
  >(
    {
      handler: async (_ctx, card, input) => {
        if (!projectId) return;
        const updated = await boardApi.updateProjectDashboardCard({
          params: { projectId, cardId: card.id },
          body: input,
        });
        setCatalogueOpen(false);
        apply(currentCards().map((it) => (it.id === card.id ? updated : it)));
      },
    },
    [alepha, boardApi, projectId],
  );

  const optimistic = useOptimisticWrite();
  const [resizing, setResizing] = useState(false);
  const resizingRef = useRef(false);

  /**
   * Width and height from the card menu or edge drag-to-resize (#Q2651, #Q5640).
   * Uses `useOptimisticWrite` straight from the pointer/menu event rather than
   * `useAction` so `projectDashboardAtom` updates in the release's own frame
   * (zero snap-back flash) without re-streaming unchanged metric values, and
   * rolls back only that card's dimensions on failure.
   */
  const resizeCard = (
    card: DashboardCardResource,
    size: { size: number; height: number },
  ) => {
    if (!projectId || resizingRef.current) return;
    const sameBoard = () => {
      const held = alepha.store.get(projectDashboardAtom);
      return (
        held.projectId === projectId &&
        (held.dashboardKey ?? "") === dashboardKey &&
        !held.computed
      );
    };
    if (!sameBoard()) return;
    const previousCard = currentCards().find((it) => it.id === card.id);
    if (!previousCard) return;
    const previousSize = {
      size: previousCard.size,
      height: previousCard.height,
    };
    resizingRef.current = true;
    setResizing(true);
    let updated: DashboardCardResource | undefined;
    void optimistic
      .run({
        apply: () => {
          alepha.store.set(projectDashboardAtom, {
            ...alepha.store.get(projectDashboardAtom),
            projectId,
            dashboardKey,
            cards: currentCards().map((it) =>
              it.id === card.id ? { ...it, ...size } : it,
            ),
          });
          return () => {
            if (!sameBoard()) return;
            alepha.store.set(projectDashboardAtom, {
              ...alepha.store.get(projectDashboardAtom),
              projectId,
              dashboardKey,
              cards: currentCards().map((it) =>
                it.id === card.id ? { ...it, ...previousSize } : it,
              ),
            });
          };
        },
        commit: async () => {
          updated = await boardApi.updateProjectDashboardCard({
            params: { projectId, cardId: card.id },
            body: size,
          });
        },
        onCommitted: () => {
          if (!sameBoard() || !updated) return;
          const committed = updated;
          alepha.store.set(projectDashboardAtom, {
            ...alepha.store.get(projectDashboardAtom),
            projectId,
            dashboardKey,
            cards: currentCards().map((it) =>
              it.id === card.id ? committed : it,
            ),
          });
        },
      })
      .finally(() => {
        resizingRef.current = false;
        setResizing(false);
      });
  };

  /**
   * Store the computed board (#Q2660): copy its tiles into stored cards in
   * one write, then open edit mode on them. No longer a step of its own
   * (#Q3675): Edit and Add card run it first on a computed board, so the
   * reader edits the board they see and never meets the distinction.
   */
  const customizeAction = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId) return;
        const made = await boardApi.customizeProjectDashboard({
          params: { projectId },
          query: onDashboard(),
        });
        alepha.store.set(projectDashboardAtom, {
          ...alepha.store.get(projectDashboardAtom),
          projectId,
          computed: false,
          cards: made.cards,
        });
        setEditOn(true);
        void loadAction.refetch();
      },
    },
    [alepha, boardApi, projectId],
  );

  /**
   * "Reset to default" (#Q2660): every member sees the computed board again.
   */
  const resetAction = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId) return;
        const confirmed = await dialog.confirm({
          title: tr("dashboard.reset.confirm"),
          description: tr("dashboard.reset.description"),
          confirmLabel: tr("dashboard.reset"),
          destructive: true,
        });
        if (!confirmed) return;
        await boardApi.resetProjectDashboard({
          params: { projectId },
          query: onDashboard(),
        });
        setEditOn(false);
        await loadAction.refetch();
      },
    },
    [alepha, boardApi, dialog, projectId, tr],
  );

  /**
   * Apply a preset to the board on screen (#Q3831), after a confirmation:
   * its cards are replaced, as Reset to default replaces them. Reset or
   * another preset undoes it.
   */
  const presetAction = useAction<[preset: DashboardPreset], void>(
    {
      handler: async (_context, preset) => {
        if (!projectId) return;
        const confirmed = await dialog.confirm({
          title: tr("dashboard.preset.confirm", {
            args: [tr(preset.labelKey as never)],
          }),
          description: tr("dashboard.preset.confirm.description"),
          confirmLabel: tr("dashboard.preset.confirm.action"),
          destructive: true,
        });
        if (!confirmed) return;
        await boardApi.applyProjectDashboardPreset({
          params: { projectId },
          query: onDashboard(),
          body: { preset: preset.key },
        });
        setEditOn(false);
        await loadAction.refetch();
      },
    },
    [alepha, boardApi, dialog, projectId, tr],
  );

  /**
   * A dashboard's name, asked for in a dialog. `null` when cancelled.
   */
  const askName = (options: {
    title: string;
    description?: string;
    defaultValue?: string;
    confirmLabel: string;
  }) =>
    dialog.prompt({
      ...options,
      label: tr("project.dashboards.name"),
      validate: (value) => {
        const length = value.trim().length;
        return length >= 1 && length <= 60
          ? null
          : tr("project.dashboards.name.invalid");
      },
    });

  /**
   * The URL of a dashboard: `/:project` for the first, its slug otherwise.
   */
  const goTo = async (target?: {
    slug?: string;
    id?: number;
    first: boolean;
  }) => {
    const projectSlug = project?.slug ?? "";
    if (!target || target.first) {
      await router.push("projectDashboard", { params: { projectSlug } });
      return;
    }
    await router.push("projectDashboardNamed", {
      params: {
        projectSlug,
        dashboardSlug: target.slug ?? `dashboard-${target.id}`,
      },
    });
  };

  /**
   * A new dashboard, then the reader lands on it: it opens empty.
   */
  const createAction = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId) return;
        const name = await askName({
          title: tr("project.dashboards.create"),
          confirmLabel: tr("project.dashboards.create.confirm"),
        });
        if (name === null) return;
        const made = await boardApi.createProjectDashboard({
          params: { projectId },
          body: { name: name.trim() },
        });
        await goTo(made);
      },
    },
    [alepha, boardApi, dialog, projectId, project?.slug, tr],
  );

  /**
   * A new dashboard started from a preset (#Q3831), named after it unless
   * the reader names it otherwise; nothing is replaced, so no confirmation.
   */
  const createFromPresetAction = useAction<[preset: DashboardPreset], void>(
    {
      handler: async (_context, preset) => {
        if (!projectId) return;
        const name = await askName({
          title: tr("project.dashboards.create"),
          defaultValue: tr(preset.labelKey as never),
          confirmLabel: tr("project.dashboards.create.confirm"),
        });
        if (name === null) return;
        const made = await boardApi.createProjectDashboard({
          params: { projectId },
          body: { name: name.trim(), preset: preset.key },
        });
        await goTo(made);
      },
    },
    [alepha, boardApi, dialog, projectId, project?.slug, tr],
  );

  /**
   * A new name moves the dashboard's link, and the dialog says so.
   */
  const renameAction = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId) return;
        const name = await askName({
          title: tr("project.dashboards.rename"),
          description: tr("project.dashboards.rename.description"),
          defaultValue: dashboard?.name ?? "",
          confirmLabel: tr("project.dashboards.rename.confirm"),
        });
        if (name === null) return;
        const renamed = await boardApi.renameProjectDashboard({
          params: { projectId },
          query: onDashboard(),
          body: { name: name.trim() },
        });
        if (renamed.first) {
          // The first stays at `/:project`: only the names change.
          await loadAction.refetch();
          return;
        }
        await goTo(renamed);
      },
    },
    [alepha, boardApi, dialog, projectId, project?.slug, dashboard, tr],
  );

  /**
   * Delete the dashboard on screen and its cards, then land on the first.
   * The confirmation names how many cards go with it.
   */
  const deleteAction = useAction<[], void>(
    {
      handler: async () => {
        if (!projectId) return;
        const count = currentCards().length;
        const confirmed = await dialog.confirm({
          title: tr("project.dashboards.delete.confirm"),
          description:
            count === 0
              ? tr("project.dashboards.delete.none")
              : count === 1
                ? tr("project.dashboards.delete.one")
                : tr("project.dashboards.delete.many", {
                    args: [String(count)],
                  }),
          confirmLabel: tr("project.dashboards.delete"),
          destructive: true,
        });
        if (!confirmed) return;
        await boardApi.deleteProjectDashboard({
          params: { projectId },
          query: onDashboard(),
        });
        if (first) {
          // The first moved on: `/:project` now shows the next one, and the
          // route is already `/:project`, so the read is all that is left.
          if (dashboardKey === "") {
            await loadAction.refetch();
            return;
          }
        }
        await goTo();
      },
    },
    [alepha, boardApi, dialog, projectId, project?.slug, first, tr],
  );

  /**
   * Every card control waits while a write runs (#E59 rule 10).
   */
  const busy =
    createAction.loading ||
    renameAction.loading ||
    deleteAction.loading ||
    removeAction.loading ||
    duplicateAction.loading ||
    addAction.loading ||
    updateAction.loading ||
    resizing ||
    customizeAction.loading ||
    resetAction.loading ||
    presetAction.loading ||
    createFromPresetAction.loading;

  const openCatalogue = () => {
    setEditing(undefined);
    setCatalogueOpen(true);
  };

  // ⚠️ At zero cards the empty state is the whole page (feedback #P2180): no
  // header, no heading, no Add button up top. It carries Add card itself, and
  // the page stretches so it can centre on both axes of the content area.
  //
  // ⚠️ Only once the atom holds THIS project's board: before the first read
  // lands `cards` is `[]` too, and treating that as empty flashed the
  // centred Add card on every open. That state is `loading`.
  /**
   * The computed slots still deciding (#Q5144, #Q5633). Decisions are
   * buffered in `stagedCards`/`stagedValues` while slots remain pending and
   * committed together once every slot settles so the grid never reflows
   * mid-stream.
   */
  const pending = mine ? (board.pendingSlots?.length ?? 0) : 0;
  const loading = !mine || (computed && (values === undefined || pending > 0));
  const empty = !loading && cards.length === 0;

  // Activity keeps its corner on the two pages that draw no bar (#Q6830): its
  // icon is the only way in beside the palette.
  const barless = (
    <div className="absolute end-3 top-2">
      <ProjectDashboardActivity />
    </div>
  );

  // An archived project has no board (#Q2662): a notice and a link to what
  // it kept, rendered here, never a redirect.
  if (project?.archivedAt) {
    const has = (key: string) =>
      project.capabilities.some((capability) => capability.key === key);
    return (
      <div className="@container relative flex min-h-0 w-full flex-1 flex-col overflow-y-auto px-8 pt-6 pb-10">
        {barless}
        <ProjectDashboardArchived
          projectSlug={project.slug ?? ""}
          destination={
            has("remember")
              ? "projectFolios"
              : has("plan")
                ? "projectQuests"
                : undefined
          }
        />
      </div>
    );
  }

  // The bar, with its selector, also renders on an empty dashboard when the
  // project has more than one (#Q3300): without it a new, empty dashboard
  // would have no way back. A single empty board keeps the header-less page.
  // Once `mine` is true, keep the real header mounted while a computed board
  // streams (e.g. on initial load or time-window change) so controls never
  // unmount into skeletons and the 45px bar height stays constant (#Q5633).
  const showLoadingHeader = !mine;
  const boardReady = mine && (loading || !empty || dashboards.length > 1);

  // ⚠️ The page scrolls itself: a full-width route sits in an
  // `overflow-hidden` wrapper (`ROUTES_FULL_WIDTH` in `ProjectView`), so
  // without `flex-1 overflow-y-auto` on the inner box a board taller than the
  // window is clipped with no scrollbar. The header bar sits above that box,
  // edge to edge and outside the content padding, so it stays put while the
  // tiles scroll under it.
  return (
    <div className="flex min-h-0 w-full flex-1 flex-col">
      {showLoadingHeader && (
        // Reserve ProjectDashboardHeader's exact bar height above
        // `dashboard-page` during initial loading so mounting the real header
        // never shifts the grid downward (#Q5633).
        <div
          data-testid="dashboard-header-loading"
          aria-hidden="true"
          className="chrome flex shrink-0 items-center gap-2 border-b px-3 py-2"
        >
          <Skeleton className="h-7 w-32" />
          <span className="flex-1" />
          <Skeleton className="h-7 w-36" />
        </div>
      )}
      {boardReady && (
        <ProjectDashboardHeader
          canEdit={canEdit}
          first={first}
          computed={computed}
          editing={editMode}
          onToggleEditing={() =>
            computed ? void customizeAction.run() : setEditOn((on) => !on)
          }
          onAdd={() =>
            computed
              ? void customizeAction.run().then((result) => {
                  if (result.ok) openCatalogue();
                })
              : openCatalogue()
          }
          onWindowChange={(days) => {
            // One resolve per change, never an interval (folio #1057).
            alepha.store.set(dashboardWindowAtom, { days });
            void loadAction.refetch();
          }}
          onReset={() => void resetAction.run()}
          onApplyPreset={(preset) => void presetAction.run(preset)}
          onCreateFromPreset={(preset) =>
            void createFromPresetAction.run(preset)
          }
          busy={busy}
          lead={
            <ProjectDashboardSelector
              projectSlug={project?.slug ?? ""}
              dashboards={dashboards}
              current={dashboard}
              canEdit={canEdit}
              onCreate={() => void createAction.run()}
              onRename={() => void renameAction.run()}
              onDelete={() => void deleteAction.run()}
              busy={busy}
            />
          }
        />
      )}
      {/* The dormant line, on a line of its own under the bar: the selector
          took the bar's left (#Q3300). */}
      {boardReady && computed && board.dormantSince && (
        <div className="shrink-0 border-b px-4 py-2">
          <ProjectDashboardDormant since={board.dormantSince} />
        </div>
      )}
      <div
        data-testid="dashboard-page"
        // `lore-dashboard-grid` (main.css): a plain sheet for the board's rules.
        className="lore-dashboard-grid @container relative flex min-h-0 w-full flex-1 flex-col overflow-y-auto p-3"
      >
        {loading ? (
          <ProjectDashboardLoading />
        ) : empty ? (
          <>
            {!boardReady && barless}
            <ProjectDashboardEmpty
              canEdit={canEdit}
              hasOfferableMetric={hasOfferableMetric}
              onAdd={openCatalogue}
            />
          </>
        ) : (
          <DashboardGrid
            cards={shown}
            values={values}
            metrics={metrics}
            boardProjectId={projectId}
            canEdit={editMode}
            onReorder={(ids) => void reorderAction.run(ids)}
            onAdd={openCatalogue}
            onChangeScope={(card) => {
              setEditing(card);
              setCatalogueOpen(true);
            }}
            onResize={resizeCard}
            onDuplicate={(card) => void duplicateAction.run(card)}
            onRemove={(card) => void removeAction.run(card)}
            busy={busy}
          />
        )}
      </div>

      {/*
       * Kept mounted and re-keyed rather than mounted by a condition: the
       * drawer needs to survive `open` going false long enough to animate
       * out, and its step state has to start from `editing` every time the
       * panel opens for a different card.
       */}
      <DashboardCatalogue
        key={editing?.id ?? "new"}
        open={catalogueOpen}
        board="project"
        boardProjectId={projectId}
        cards={cards}
        projects={project ? [project] : []}
        apps={apps}
        subjects={subjects}
        projectTags={tags}
        editing={editing}
        onClose={() => setCatalogueOpen(false)}
        onAdd={(input) => void addAction.run(input)}
        onUpdate={(card, input) => void updateAction.run(card, input)}
        busy={busy}
        saving={addAction.loading || updateAction.loading}
      />
    </div>
  );
};

export default ProjectDashboard;
