import {
  TimeAgo,
  Badge,
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useClipboard,
  useDialog,
  useOptimisticWrite,
  useToast,
  UserAvatar,
} from "@alepha/ui";
import {
  type ColumnDef,
  DataTable,
  dataTableFilterKeys,
  type DataTableFilterFields,
  type BulkAction,
  type BulkActionContext,
  type BulkMenuAction,
  type RowActionContext,
} from "@alepha/ui/table";
import { prioritySchema } from "@lore/core/schemas";
import {
  capabilityOption,
  hasCapability,
  canInProject,
  currentProjectAtom,
  descriptionSnippet,
  displayName,
  type I18n,
  formatReference,
  useBulkReport,
  useProjectUsers,
  useUserPreferenceStorage,
  ProjectUserChip,
  PinnedPromptsButton,
  usePinnedPrompts,
  settleBulk,
  useProjectExport,
} from "@lore/core/web";
import { z } from "alepha";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  useClient,
  useInject,
  useQuery,
  useStore,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  Archive,
  ArchiveRestore,
  CalendarCheck,
  CircleCheck,
  CircleDashed,
  CircleDot,
  Download,
  Flame,
  Hourglass,
  Inbox,
  Hand,
  MessageCircleQuestion,
  Play,
  Rocket,
  UserRound,
  Hash,
  Layers,
  Link2,
  type LucideIcon,
  MapPin,
  Pencil,
  Plus,
  Signature,
  Flag,
  FlagOff,
  Tag,
  Trash,
  UserPlus,
  Milestone,
} from "lucide-react";
import { useState } from "react";

import type { EpicController } from "../../../../api/controllers/EpicController.ts";
import type { QuestController } from "../../../../api/controllers/QuestController.ts";
import { QUEST_EPIC_NONE } from "../../../../api/schemas/questEpicFilter.ts";
import {
  type QuestPresetKey,
  type QuestPresetQuery,
  questPresetQuery,
} from "../../../../api/schemas/questPresets.ts";
import { QUEST_RELEASE_NONE } from "../../../../api/schemas/questReleaseFilter.ts";
import {
  type QuestResource,
  type QuestStatus,
  questStatusSchema,
} from "../../../../api/schemas/questResourceSchema.ts";
import { currentAreasAtom } from "../../atoms/currentAreasAtom.ts";
import { currentEpicsAtom } from "../../atoms/currentEpicsAtom.ts";
import { currentReleasesAtom } from "../../atoms/currentReleasesAtom.ts";
import { assigneeFilterItems } from "../shared/assigneeFilterItems.tsx";
import QuestAssignee from "../shared/QuestAssignee.tsx";
import { useQuestMutations } from "../shared/useQuestMutations.ts";
import { questPromptItem } from "./prompts/questPromptItem.ts";
import {
  QUEST_PRIORITY_ICONS,
  QUEST_PRIORITY_TONE,
  QUEST_STATUS_LABEL_KEYS,
  questStatusChip,
} from "./quest/questChips.ts";
import QuestCreate from "./quest/QuestCreate.tsx";
import { formatQuestSize } from "./quest/questSize.ts";
import { releaseRowMenu } from "./releaseRowMenu.ts";

/**
 * The quests table, the Quests page's List view. `/quests` shows it or the
 * board by `questsViewAtom` (`ProjectQuestsView`), and the layout above both
 * (`QuestsPlate`) draws the tabs.
 */
const ProjectQuestsTable = () => {
  const [project] = useStore(currentProjectAtom);
  const [currentAreas] = useStore(currentAreasAtom);
  const [releases] = useStore(currentReleasesAtom);
  const [epics] = useStore(currentEpicsAtom);
  const pins = usePinnedPrompts();
  const questApi = useClient<QuestController>();
  const epicApi = useClient<EpicController>();
  const exporter = useProjectExport();
  const questMutations = useQuestMutations();
  const reportBulk = useBulkReport();
  const dateFormatter = useInject(DateTimeProvider);
  const router = useRouter();
  const { tr } = useI18n<I18n, "en">();
  const toaster = useToast();
  const optimistic = useOptimisticWrite();
  const { copy: writeClipboard } = useClipboard();
  const dialog = useDialog();
  // Shared with every surface that names a member, under
  // `["project-users", projectId]` (#E59, #Q2331), rather than a second copy
  // of the same read in an effect.
  const users = useProjectUsers();
  const auth = useAuth();
  // The table's filters, columns and sort live in the reader's preferences
  // on the server (#Q4417), not in this browser, so they follow them to
  // another device. Read before the table mounts: `ready` gates it below.
  const persistenceKey = project ? `lor.board.${project.id}` : undefined;
  const preferences = useUserPreferenceStorage(persistenceKey);
  // The row whose edit drawer is open, or nothing. Held here rather than per
  // row: one Sheet for the table, the same way the delete confirm is one
  // dialog rather than 25.
  const [editing, setEditing] = useState<QuestResource | undefined>();
  // Bumped when the edit drawer saves. A row action gets `ctx.refresh()`, but
  // the drawer outlives the menu that opened it, so this is the escape hatch
  // `refreshSignal` exists for.
  const [reload, setReload] = useState(0);
  // Bumped once a write the table settles itself has landed: a row or bulk
  // action's `ctx.refresh()`, or an optimistic write's own settle, reloads
  // the rows and leaves `reload` alone, so the presets' badges would keep
  // their counts until the tab lost focus (#Q4607).
  const [presetsReload, setPresetsReload] = useState(0);
  const refreshPresets = () => setPresetsReload((n) => n + 1);
  // The create sheet, opened from the toolbar's primary action. The same
  // drawer as the edit one below, with no row in it.
  const [creating, setCreating] = useState(false);
  // The tag filter's options. Quiet on failure: the filter hides itself
  // with nothing to offer, and the table still works. Shared by key with the
  // create form and the tag input.
  const knownTags =
    useQuery(
      {
        key: ["quest-tags", project?.id],
        enabled: !!project?.id,
        handler: () =>
          questApi.listQuestTags({
            query: { projectId: project?.id as number },
          }),
        onError: () => {},
      },
      [questApi, project?.id],
    ).data ?? NO_TAGS;

  // The presets' badges. Re-read whenever the table refreshes, so a quest
  // taken, finished or re-prioritised here moves them, and on a tab return
  // as the table is (#Q4069). Quiet on failure: the rail then draws no
  // badges.
  const presetCounts = useQuery(
    {
      key: ["quest-presets", project?.id, reload, presetsReload],
      enabled: !!project?.id,
      // A bump is a new key: without this the badges, and the Next preset
      // that needs the answer, vanished until the read landed, after every
      // write.
      keepPreviousData: true,
      refetchOnFocus: true,
      staleTime: [10, "seconds"],
      handler: () =>
        questApi.getQuestPresets({
          params: { projectId: project?.id as number },
        }),
      onError: () => {},
    },
    [questApi, project?.id, reload, presetsReload],
  ).data;

  // Every write below is a `useAction` (#E59, #Q2331). The eight
  // `useQuestMutations` calls keep rejecting (#E59 rule 2) and run inside
  // the handlers, with their confirmation and `refresh()`, so a refusal is
  // toasted once by the root `ActionErrorToaster` and nothing follows it.
  // `DataTable` runs row and bulk actions fire-and-forget, so before this a
  // refusal was an unhandled rejection that said nothing.

  /**
   * The same write `QuestReleaseControl` makes on the quest's own rail, from
   * the row menu instead. `null` detaches; an absent key would leave the
   * attachment alone, which is why the caller passes one or the other and
   * never `undefined`.
   *
   * Not `questMutations.attachToRelease`: that one is the bulk path, takes a
   * list, and its `releaseId` is a plain number because bulk never detaches.
   */
  const setReleaseAction = useAction<
    [quest: QuestResource, releaseId: number | null, refresh: () => void],
    void
  >(
    {
      handler: async (_ctx, quest, releaseId, refresh) => {
        await questApi.updateQuestById({
          params: { id: quest.id },
          body: { releaseId },
        });
        // The Release column is drawn from the row, so it repaints only once
        // the fetch comes back with the new value. Next release's badge
        // counts it too.
        refresh();
        refreshPresets();
      },
      invalidates: project ? [["quest", project.id]] : undefined,
    },
    [questApi, project],
  );

  const ref = (quest: QuestResource) => formatReference("quest", quest.shortId);

  /**
   * Every row transition below is optimistic. The row changes on screen in
   * the same frame as the click and the request leaves at once; a refusal
   * puts the row back. There is no Undo: a delete is guarded by its confirm,
   * the rest by their inverse in the row menu.
   */
  // Not `useAction`s: an optimistic change must reach the screen in the
  // click's own frame, and `useAction` awaits its begin listeners before the
  // handler runs (80 ms measured in dev). `optimistic.run` reports its own
  // failures through the same `react:action:error` channel.
  const accept = (quest: QuestResource, ctx: RowActionContext<QuestResource>) =>
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.accepted", { args: [ref(quest)] }),
      apply: () =>
        ctx.optimistic.patch(quest, {
          ...quest,
          acceptedAt: dateFormatter.nowISOString(),
          metadata: { ...quest.metadata, status: "in_progress" },
        }),
      commit: () => questMutations.accept(quest.id),
    });

  const shelve = (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) => {
    // No confirm: Unshelve is the way back. What a confirm would have said,
    // "this leaves others blocked", is read beside the write and follows as
    // a warning if it applies. A warning that could not
    // be read stays quiet.
    void questApi
      .getQuestLine({ params: { id: quest.id } })
      .then((line) =>
        line.dependents
          .filter((d) => !d.completedAt)
          .map((d) => formatReference("quest", d.shortId)),
      )
      .then((blocked) => {
        if (blocked.length > 0) {
          toaster.warning(
            tr("board.done.blocks", { args: [blocked.join(", ")] }),
          );
        }
      })
      .catch(() => null);
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.shelved", { args: [ref(quest)] }),
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.shelve(quest.id),
    });
  };

  const unshelve = (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) =>
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.unshelved", { args: [ref(quest)] }),
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.unshelve(quest.id),
    });

  // The one irreversible verb keeps a confirm; once confirmed, the delete is
  // sent at once.
  const remove = async (
    quest: QuestResource,
    ctx: RowActionContext<QuestResource>,
  ) => {
    const confirmed = await dialog.confirm({
      title: tr("board.confirm-delete-title"),
      description: tr("board.confirm-delete-message"),
      destructive: true,
    });
    if (!confirmed) return;
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.deleted", { args: [ref(quest)] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(quest),
      commit: () => questMutations.remove(quest.id),
    });
  };

  // The bulk writes settle per id through `settleBulk` and report refusals
  // in `useBulkReport`, so they do not throw for a refused row; they are
  // actions for the busy state and for anything failing outside that.
  const count = (ids: number[]) => String(ids.length);

  const shelveMany = (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    // Any open quest can be shelved, an accepted or held one included
    // (#Q3546: the server hands it back in the same write). A completed or
    // already shelved row is counted here and never sent, so it costs a
    // note, not the batch.
    const eligible = selected.filter(
      (quest) => !quest.completedAt && !quest.shelvedAt,
    );
    const skipped = selected.length - eligible.length;
    if (eligible.length === 0) {
      toaster.error(tr("board.bulk.shelve.none"));
      return;
    }
    const ids = eligible.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkShelved", { args: [count(ids)] }),
      description:
        skipped > 0
          ? tr("board.bulk.shelve.skipped", { args: [String(skipped)] })
          : undefined,
      apply: () => ctx.optimistic.remove(eligible),
      commit: async () => {
        const outcome = await questMutations.shelveMany(ids);
        // A refused row comes back on its own: the settle reloads the
        // page and the server still lists it.
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  const unshelveMany = (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const eligible = selected.filter((quest) => quest.shelvedAt);
    const skipped = selected.length - eligible.length;
    if (eligible.length === 0) {
      toaster.error(tr("board.bulk.unshelve.none"));
      return;
    }
    const ids = eligible.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkUnshelved", { args: [count(ids)] }),
      description:
        skipped > 0
          ? tr("board.bulk.unshelve.skipped", { args: [String(skipped)] })
          : undefined,
      apply: () => ctx.optimistic.remove(eligible),
      commit: async () => {
        const outcome = await questMutations.unshelveMany(ids);
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  // Mark ready (feedback #2587): offered only on a selection of drafts. A
  // draft its epic owns cannot be readied on its own (the server refuses
  // it, naming the epic), nor can a shelved draft (unshelved first), so
  // both are counted as skipped and never sent.
  const readyManyAction = useAction<
    [selected: QuestResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, selected, ctx) => {
        const eligible = selected.filter(
          (quest) => quest.draftAt && !quest.epicId && !quest.shelvedAt,
        );
        const skipped = selected.length - eligible.length;
        const outcome = await questMutations.readyMany(
          eligible.map((quest) => quest.id),
        );
        reportBulk(
          outcome,
          tr("board.bulk.readied", { args: [count(outcome.done)] }),
          skipped > 0
            ? tr("board.bulk.ready.skipped", { args: [String(skipped)] })
            : undefined,
        );
        // `reload`, not `ctx.refresh()`: it refreshes the table AND the
        // presets' badges, and readying moves Draft's and Open's counts.
        setReload((n) => n + 1);
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr],
  );

  const attachToReleaseAction = useAction<
    [
      release: { id: number; tag?: string; title: string },
      selected: QuestResource[],
      ctx: BulkActionContext,
    ],
    void
  >(
    {
      handler: async (_ctx, release, selected, ctx) => {
        const outcome = await questMutations.attachToRelease(
          selected.map((quest) => quest.id),
          release.id,
        );
        reportBulk(
          outcome,
          tr("board.bulk.released", {
            args: [count(outcome.done), release.tag ?? release.title],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr],
  );

  // Assign (#Q3714): offered only while no selected quest has an assignee,
  // so it never silently takes a quest from somebody.
  const assignManyAction = useAction<
    [
      user: { id: string; label: string },
      selected: QuestResource[],
      ctx: BulkActionContext,
    ],
    void
  >(
    {
      handler: async (_ctx, user, selected, ctx) => {
        const outcome = await questMutations.assignMany(
          selected.map((quest) => quest.id),
          user.id,
        );
        reportBulk(
          outcome,
          tr("board.bulk.assigned", {
            args: [count(outcome.done), user.label],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [questMutations, reportBulk, tr],
  );

  // Create epic (#Q3714): offered only while no selected quest is in an
  // epic. The epic starts as a draft, as every new epic does, and the
  // selection is filed under it one quest at a time.
  const createEpicAction = useAction<
    [title: string, selected: QuestResource[], ctx: BulkActionContext],
    void
  >(
    {
      handler: async (_ctx, title, selected, ctx) => {
        if (!project) return;
        const epic = await epicApi.createEpic({
          params: { projectId: project.id },
          body: { title },
        });
        const outcome = await settleBulk(
          selected.map((quest) => quest.id),
          (questId) =>
            epicApi.attachQuest({
              params: { id: epic.id },
              body: { questId },
            }),
        );
        reportBulk(
          outcome,
          tr("board.bulk.epic.created", {
            args: [String(epic.number), count(outcome.done)],
          }),
        );
        ctx.refresh();
        refreshPresets();
        ctx.clearSelection();
      },
    },
    [epicApi, project?.id, reportBulk, tr],
  );

  const createEpicFor = async (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const title = await dialog.prompt({
      title: tr("board.bulk.epic.title", { args: [String(selected.length)] }),
      description: tr("board.bulk.epic.description"),
      label: tr("board.bulk.epic.label"),
      validate: (value) =>
        value.trim().length < 3 || value.trim().length > 80
          ? tr("board.bulk.epic.invalid")
          : null,
    });
    if (title) void createEpicAction.run(title.trim(), selected, ctx);
  };

  const removeMany = async (
    selected: QuestResource[],
    ctx: BulkActionContext<QuestResource>,
  ) => {
    const n = String(selected.length);
    const confirmed = await dialog.confirm({
      title: tr("board.bulk.delete.title", { args: [n] }),
      description: tr("board.confirm-delete-message"),
      confirmLabel: tr("board.bulk.delete.confirm", { args: [n] }),
      cancelLabel: tr("common.cancel"),
      destructive: true,
    });
    if (!confirmed) return;
    const ids = selected.map((quest) => quest.id);
    ctx.clearSelection();
    void optimistic.run({
      onCommitted: refreshPresets,
      message: tr("board.done.bulkDeleted", { args: [count(ids)] }),
      intent: "primary",
      apply: () => ctx.optimistic.remove(selected),
      commit: async () => {
        const outcome = await questMutations.removeMany(ids);
        if (outcome.failed.length > 0) reportBulk(outcome, "");
      },
    });
  };

  // Page-wide (#E59 rule 10): every row and bulk write waits while any of
  // them runs. The bulk bar has no disabled state, so its buttons hide.
  const busy =
    setReleaseAction.loading ||
    attachToReleaseAction.loading ||
    readyManyAction.loading ||
    assignManyAction.loading ||
    createEpicAction.loading;

  const renderAvatar = (userId?: string) => {
    const user = userId ? users.find((u) => u.id === userId) : undefined;
    return <UserAvatar public user={user} className="size-6" />;
  };

  if (!project) return null;

  const areaOptions = (currentAreas ?? []).map((a) => ({
    value: a.name,
    label: a.name,
  }));

  // Every release, published included: this is a filter over history, not a
  // picker for an attachment, so hiding what has shipped would make the
  // table unable to answer "what went into 0.27.0".
  //
  // Led by an empty choice, which is not a release: "what is still
  // unassigned" is the question a release planner asks most, and every option
  // being a release left it unanswerable. Every quest filter labels its empty
  // choice "None" (#Q3415): the chip then reads "Release: None", and "all" is
  // the control's clear label, so the two cannot be confused.
  const releaseOptions = [
    {
      value: QUEST_RELEASE_NONE,
      label: tr("board.filter.noRelease"),
    },
    ...(releases ?? []).map((r) => ({
      value: String(r.id),
      label: r.tag ?? r.title,
    })),
  ];

  // Every epic, whatever its status: naming an epic here is addressing it,
  // so a draft epic's quests are listed although the backlog hides them.
  //
  // Led by the empty choice, "None", for the reason the release list is.
  const epicsEnabled = capabilityOption(project, "plan", "epics");
  // Live quests (#E154): which deployed copy runs each quest, read from Ship
  // through `getQuests`. Only a project that deploys has an answer.
  // App names are `app:read`, which a viewer of an open project lacks
  // (#Q3794): the server ignores both switches without it.
  const liveEnabled =
    hasCapability(project, "ship") && canInProject(project, "app:read");
  const epicOptions = [
    {
      value: QUEST_EPIC_NONE,
      label: tr("board.filter.noEpic"),
    },
    ...(epics ?? []).map((e) => ({
      value: String(e.id),
      label: `${formatReference("epic", e.number)} - ${e.title}`,
    })),
  ];

  /**
   * The board's filters. Every filter but `search` is a LIST, and empty means
   * all: "new or in progress", or two areas at once, has to be expressible
   * here as it is on the board (quest #1644). On the wire each list is
   * comma-joined into one query param, which is what `getQuests` accepts; a
   * repeated key keeps only the last value.
   *
   * `statusOp` and `tagOp` are generated by the table from `operators`, under
   * the names a shared link already carries.
   */
  const filterFields = {
    search: { preset: "search" },
    /**
     * `questStatusSchema` gives the options, so widening the enum brings its
     * new value here; the list used to be hand-written, and a status added to
     * the schema was silently missing from the filter. Its order is the
     * enum's, which is the order the list always had.
     *
     * is / is not: several statuses under "is not" exclude all of them, and
     * shelved quests stay out unless named - see `getQuests`.
     */
    status: {
      schema: z.array(questStatusSchema),
      label: tr("board.filter.status"),
      icon: CircleDot,
      // On the bar from the start. "Which of these are still open" is the
      // question this table is opened with, and a filter behind the "+" is
      // one the reader has to know exists before they can ask it.
      mode: "default",
      operators: "is",
      optionLabel: (status: QuestStatus) => tr(QUEST_STATUS_LABEL_KEYS[status]),
      control: {
        clearLabel: tr("board.filter.allStatuses"),
      },
    },
    area: {
      schema: z.array(z.string()),
      label: tr("board.filter.area"),
      icon: MapPin,
      items: areaOptions,
      // Beside Status, for the same reason. `hidden` still wins over the
      // mode: a project with no areas draws no empty Areas control, since
      // the bar skips a hidden field that holds nothing.
      mode: "default",
      hidden: areaOptions.length === 0,
      control: {
        clearLabel: tr("board.filter.allAreas"),
        // Opted in rather than left to the option count. Areas are named by
        // import path (`lore/quests`, `lore/folios`), so the "select every
        // match" row - the whole of feedback #2009 - only appears once a
        // prefix has been TYPED, and typing needs this field.
        searchable: true,
      },
    },
    tag: {
      schema: z.array(z.string()),
      label: tr("board.filter.tag"),
      icon: Tag,
      items: knownTags.map((tag) => ({ label: tag, value: tag })),
      hidden: knownTags.length === 0,
      // Tags are the one column here holding several values, so they alone
      // get "all of".
      operators: "any-all-none",
      control: {
        clearLabel: tr("board.filter.allTags"),
      },
    },
    // The releases' numeric ids, carried as strings because that is what a
    // select's value is. Coerced back on the way into the query.
    release: {
      schema: z.array(z.string()),
      label: tr("board.filter.release"),
      icon: Flag,
      items: releaseOptions,
      hidden: (releases ?? []).length === 0,
      control: {
        clearLabel: tr("board.filter.allReleases"),
      },
    },
    // The preset bar's filters (`questPresets.ts`). Each is offered under
    // the "+" too, so a chip a preset set reads like any other filter and
    // can be changed or removed the same way.
    // A member's value is their user id (#Q4820): the server filters on
    // who took the quest, and ignores an id that is not a member.
    assignee: {
      schema: z.string(),
      label: tr("board.filter.assignee"),
      icon: UserRound,
      // Shared with the board's Assigned filter (#Q4823).
      items: assigneeFilterItems(users, auth.user?.id, tr),
    },
    priority: {
      schema: z.array(prioritySchema),
      label: tr("board.filter.priority"),
      icon: Flame,
      items: z.schema
        .enumOptions(prioritySchema)
        .toReversed()
        .map((value) => ({
          value,
          label: tr(`dashboard.filterValue.${value}`),
        })),
      control: {
        clearLabel: tr("board.filter.allPriorities"),
      },
    },
    stale: {
      schema: z.enum(["7", "14", "30"]),
      label: tr("board.filter.stale"),
      icon: Hourglass,
      items: ["7", "14", "30"].map((days) => ({
        value: days,
        label: tr("board.filter.days", { args: [days] }),
      })),
    },
    completed: {
      schema: z.enum(["7", "14", "30"]),
      label: tr("board.filter.completedWithin"),
      icon: CalendarCheck,
      items: ["7", "14", "30"].map((days) => ({
        value: days,
        label: tr("board.filter.days", { args: [days] }),
      })),
    },
    // "Completed, not live anywhere" (#E154): done quests with a recorded
    // commit that no deployed copy runs. The server lists nothing while any
    // copy's set is unknown or partial, rather than claim "not live".
    live: {
      schema: z.enum(["not"]),
      label: tr("board.filter.live"),
      icon: Rocket,
      items: [{ value: "not", label: tr("board.filter.live.not") }],
      hidden: !liveEnabled,
    },
    // Epic ids as strings, plus the sentinel, as for `release`. Offered with
    // no epic yet too: "None" is then every quest, which is true, and the
    // entry does not come and go with the first epic.
    epic: {
      schema: z.array(z.string()),
      label: tr("board.filter.epic"),
      icon: Layers,
      items: epicOptions,
      hidden: !epicsEnabled,
      control: {
        clearLabel: tr("board.filter.allEpics"),
        searchable: true,
      },
    },
  } satisfies DataTableFilterFields;

  /**
   * The slice of the URL the table seeds from, as a remount key.
   *
   * Derived from the filters' own keys, operator keys included, rather than a
   * hand-written list, so a filter added above is linkable and re-seedable
   * without a second edit here. Reading `router.query` is all this does: the
   * filters are never written back (#156).
   */
  const seedKey = dataTableFilterKeys(filterFields)
    .map((key) => `${key}=${router.query[key] ?? ""}`)
    .join("&");

  // The presets rail beside the table: each one a set of this table's
  // filters (`questPresets.ts`), with a badge counted by the server from the
  // same query. Next appears only while a release is open.
  const presetItems = PRESETS.flatMap((preset) => {
    const query = questPresetQuery(preset.key, presetCounts?.nextRelease?.id);
    if (!query) return [];
    return [
      {
        key: preset.key,
        label: tr(`quest.presets.${preset.key}`),
        hint:
          preset.key === "next" && presetCounts?.nextRelease
            ? tr("quest.presets.next.hint", {
                args: [presetCounts.nextRelease.label],
              })
            : tr(`quest.presets.${preset.key}.hint`),
        icon: preset.icon,
        group: preset.group,
        tone: preset.tone,
        count: preset.quiet ? undefined : presetCounts?.counts?.[preset.key],
        values: presetValues(query),
      },
    ];
  });

  // Triage in bulk: the checkbox column exists because this array is not
  // empty. Every action refreshes and then clears, in that order, since a
  // selection surviving a delete points at rows that no longer exist.
  const bulkActions: Array<
    BulkAction<QuestResource> | BulkMenuAction<QuestResource>
  > = [];

  if (questApi.readyQuest.can()) {
    bulkActions.push({
      // Matches ProjectEpics' Mark as ready icon.
      icon: Play,
      label: tr("board.bulk.ready"),
      // Only on a selection of drafts, holding at least one the server will
      // ready: loose and not shelved.
      visible: (selected) =>
        !busy &&
        selected.every((quest) => quest.draftAt) &&
        selected.some((quest) => !quest.epicId && !quest.shelvedAt),
      onClick: (selected, ctx) => void readyManyAction.run(selected, ctx),
    });
  }

  if (questApi.updateQuestById.can()) {
    bulkActions.push({
      icon: Flag,
      label: tr("board.bulk.release"),
      visible: () => !busy,
      // The filter column above lists EVERY release, published included,
      // because it filters over history. This must not: attaching to a
      // published release is refused server-side, so a published entry
      // here would be a menu item that can only fail.
      items: () =>
        (releases ?? [])
          .filter((release) => !release.releasedAt)
          .map((release) => ({
            label: release.tag ?? release.title,
            onClick: (selected, ctx) =>
              void attachToReleaseAction.run(release, selected, ctx),
          })),
    });
  }

  if (questApi.assignQuest.can()) {
    bulkActions.push({
      icon: UserPlus,
      label: tr("board.bulk.assign"),
      // Drafts included (#E196): assigning starts nothing, so a draft
      // stays a draft, assigned.
      visible: (selected) =>
        !busy && selected.every((quest) => !quest.acceptedBy),
      items: () =>
        users
          .filter((user) => user.assignable !== false)
          .map((user) => {
            const label = displayName(user, user.id);
            return {
              label,
              onClick: (selected, ctx) =>
                void assignManyAction.run(
                  { id: user.id, label },
                  selected,
                  ctx,
                ),
            };
          }),
    });
  }

  if (epicApi.createEpic.can() && epicApi.attachQuest.can()) {
    bulkActions.push({
      icon: Milestone,
      label: tr("board.bulk.epic"),
      visible: (selected) => !busy && selected.every((quest) => !quest.epicId),
      onClick: (selected, ctx) => void createEpicFor(selected, ctx),
    });
  }

  // The selection as a zip of Markdown files (#E198), through the export
  // job: the selection stays, since nothing about the rows changed.
  if (exporter.can) {
    bulkActions.push({
      icon: Download,
      label: tr("board.bulk.export"),
      visible: () => !busy && !exporter.run.loading,
      onClick: (selected) =>
        void exporter.run.run({
          kinds: ["quests"],
          filters: { quests: selected.map((quest) => quest.shortId) },
        }),
    });
  }

  // Copy selected quest references (#Q5524): needs no write permission and
  // keeps the selection intact, since nothing about the rows changed.
  bulkActions.push({
    icon: Hash,
    label: tr("board.action.copyId"),
    visible: () => !busy,
    onClick: (selected) => {
      const references = selected
        .map((quest) => formatReference("quest", quest.shortId))
        .join(", ");
      void writeClipboard(references, {
        copiedMessage: tr("board.action.copiedId", { args: [references] }),
        errorMessage: tr("board.action.copyIdError"),
      });
    },
  });

  if (questApi.shelveQuest.can()) {
    bulkActions.push({
      icon: Archive,
      label: tr("board.bulk.shelve"),
      // Offered only when something in the selection is not shelved yet; a
      // selection of shelved rows has nothing for it to do (feedback #2063).
      visible: (selected) =>
        !busy && selected.some((quest) => !quest.shelvedAt),
      onClick: (selected, ctx) => shelveMany(selected, ctx),
    });
  }

  if (questApi.unshelveQuest.can()) {
    bulkActions.push({
      icon: ArchiveRestore,
      label: tr("board.bulk.unshelve"),
      // And this one only when at least one selected row is shelved. A mixed
      // selection shows both, each acting on the rows it fits.
      visible: (selected) => !busy && selected.some((quest) => quest.shelvedAt),
      onClick: (selected, ctx) => unshelveMany(selected, ctx),
    });
  }

  if (questApi.deleteQuest.can()) {
    bulkActions.push({
      icon: Trash,
      label: tr("board.bulk.delete"),
      destructive: true,
      visible: () => !busy,
      onClick: (selected, ctx) => void removeMany(selected, ctx),
    });
  }

  // Shared by the table and the placeholder drawn while the saved state
  // loads, so the two show the same headers.
  const columns: Record<string, ColumnDef<QuestResource>> = {
    status: {
      label: tr("board.table.status"),
      mobile: "badge",
      // The mark sits under the middle of its header (#Q4613).
      align: "center",
      cell: (quest: QuestResource) => {
        // A draft is a dashed ring rather than a dot (#E178): the
        // dashed circle its chip wears, so it does not read as a
        // to-do quest in monochrome. On hold is a pause sign, two bars
        // (#Q4613), so it reads as stopped rather than as an error, and
        // without its colour. Its label shows in a Tooltip on
        // hover (#Q4588), never the browser's native title, and is the
        // mark's accessible name (`role="img"`, which `aria-label` needs
        // to be allowed on a span).
        const status = quest.metadata.status;
        const colors: Record<QuestStatus, string> = {
          draft: "rounded-full border-2 border-dashed border-violet-500",
          todo: "rounded-full bg-blue-500",
          in_progress: "rounded-full bg-orange-500",
          on_hold: "justify-between",
          // Landing (#Q5099, #Q5488): completed, its pull request still open,
          // a cyan ring rather than the blue to-do dot.
          landing: "rounded-full border-2 border-cyan-500",
          completed: "rounded-full bg-green-500",
          shelved: "rounded-full bg-muted-foreground/50",
        };
        const label = tr(questStatusChip(quest).labelKey);
        return (
          <Tooltip>
            <TooltipTrigger
              render={
                <span
                  role="img"
                  aria-label={label}
                  data-testid={`quest-status-dot-${quest.shortId}`}
                  className={`inline-flex size-2.5 align-middle ${colors[status]}`}
                >
                  {status === "on_hold" && (
                    <>
                      <span className="bg-danger h-full w-[3px] rounded-[1px]" />
                      <span className="bg-danger h-full w-[3px] rounded-[1px]" />
                    </>
                  )}
                </span>
              }
            />
            <TooltipContent>{label}</TooltipContent>
          </Tooltip>
        );
      },
    },
    assignedTo: {
      label: tr("board.table.assigned"),
      mobile: "meta",
      cell: (quest: QuestResource) => {
        if (!quest.acceptedBy) {
          return <span className="text-muted-foreground">-</span>;
        }
        const user = users.find((u) => u.id === quest.acceptedBy);
        // The avatar and its card: name, username, rank, and when
        // they took it (#Q3829); the agent job working it for them in
        // front (#Q4353).
        return (
          <QuestAssignee
            quest={quest}
            memberName={String(displayName(user, quest.acceptedBy))}
            member={
              <ProjectUserChip
                user={user}
                fallback={renderAvatar(quest.acceptedBy)}
                detail={
                  quest.acceptedAt
                    ? `${tr("board.table.started")} ${dateFormatter.of(quest.acceptedAt).fromNow()}`
                    : undefined
                }
              />
            }
          />
        );
      },
    },
    title: {
      label: tr("board.table.title"),
      sortable: true,
      mobile: "title",
      // `w-full max-w-0` is what makes truncation follow the available
      // width instead of a character count: the table is auto-layout,
      // so `max-width: 0` stops this column claiming its content width
      // and `width: 100%` makes it absorb whatever the other columns
      // leave. Without the pair, the column grows to fit the longest
      // title and `text-overflow: ellipsis` never fires.
      //
      // `min-w-48` is the floor the pair needs. Once the other columns'
      // intrinsic widths fill the container there is nothing left for
      // `width: 100%` to claim, and `max-width: 0` then collapses this
      // column to literally zero — at 1024px the titles disappeared
      // entirely and the header overlapped the next one. min-width wins
      // over max-width, so the column stops shrinking there and the
      // table's own `overflow-x-auto` container takes over.
      className: "w-full max-w-0 min-w-48",
      cell: (quest: QuestResource) => (
        <div className="flex flex-col overflow-hidden whitespace-nowrap">
          {/* A real anchor, not a span inside the clickable row: that
              way the browser owns shift / cmd / middle click, shows the
              target URL on hover, and offers "copy link address". The
              router bails on modified clicks without preventDefault, so
              a new tab opens natively while a plain click still routes
              in place. Same reasoning as the project switcher's rows
              (Lore feedback #61).

              `stopPropagation` because the row carries `onRowClick`
              too, and without it a plain click navigates twice: once
              through the anchor, once through the row. It is the guard
              the table's own checkbox cell already uses. */}
          <Link
            href={router.path("projectQuest", {
              params: {
                projectSlug: router.state.params.projectSlug,
                shortId: String(quest.shortId),
              },
            })}
            onClick={(e) => e.stopPropagation()}
            className={`truncate text-sm font-medium ${quest.completedAt ? "text-muted-foreground line-through" : ""}`}
            title={`${formatReference("quest", quest.shortId)} - ${quest.title}`}
          >
            {/* The id carries the title's own colour: it is part of
                the name, not an annotation on it. Only the separator
                is muted, same treatment as the quest header. */}
            {formatReference("quest", quest.shortId)}{" "}
            <span className="text-muted-foreground">-</span> {quest.title}
          </Link>
          {quest.description && (
            <span className="text-muted-foreground truncate text-xs">
              {descriptionSnippet(quest.description)}
            </span>
          )}
        </div>
      ),
    },
    tags: {
      label: tr("board.table.tags"),
      mobile: "detail",
      // One line, always. As wrapping chips this column set the row
      // height: a quest with five tags stood three rows tall and threw
      // the whole table's rhythm out, and the tallest row won.
      //
      // `max-w-0` + `truncate` is what actually holds the line. Without
      // the pair the cell claims its content width and the text never
      // reaches the ellipsis, so a long tag list would still push the
      // table wide instead of tall. Same trick the title column uses,
      // and `min-w-24` keeps it from collapsing to nothing.
      className: "max-w-0 min-w-24",
      cell: (quest: QuestResource) =>
        quest.tags && quest.tags.length > 0 ? (
          <span
            className="text-muted-foreground block truncate text-xs"
            title={quest.tags.join(", ")}
          >
            {quest.tags.join(", ")}
          </span>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    releaseId: {
      label: tr("board.table.release"),
      mobile: "badge",
      // Niche enough to start hidden, like `linked`: most projects run
      // one release at a time and the filter above answers the common
      // question. The column is for reading a mixed list.
      defaultHidden: true,
      className: "w-28",
      cell: (quest: QuestResource) => {
        const release = releases?.find((r) => r.id === quest.releaseId);
        return release ? (
          <Badge variant="outline" className="font-mono">
            <Flag className="size-3" />
            {release.tag ?? release.title}
          </Badge>
        ) : (
          <span className="text-muted-foreground">-</span>
        );
      },
    },
    epicId: {
      label: tr("board.table.epic"),
      mobile: "badge",
      // Hidden by default, like its two neighbours: most quests carry no
      // epic at all, and the ones that do are read from the epic's own
      // page more often than from here.
      defaultHidden: true,
      className: "w-24",
      cell: (quest: QuestResource) => {
        // ⚠️ Resolved, never printed raw. `quest.epicId` is the global
        // database id; the identifier a reader knows and the one
        // `/epics/:epicNumber` takes is the per-project `number`.
        // Rendering `#${quest.epicId}` prints a number nobody
        // recognises AND links to a different epic, and both failures
        // look like a working column.
        const epic = epics?.find((e) => e.id === quest.epicId);
        if (!epic) {
          return <span className="text-muted-foreground">-</span>;
        }
        return (
          <Tooltip>
            <TooltipTrigger
              render={
                // A real anchor for the same reasons the title column
                // gives, `stopPropagation` included: the row carries
                // `onRowClick` to the quest, so without it a click here
                // navigates twice, once to the epic and once to the
                // quest.
                <Link
                  href={router.path("projectEpic", {
                    params: {
                      projectSlug: router.state.params.projectSlug,
                      epicNumber: String(epic.number),
                    },
                  })}
                  onClick={(e) => e.stopPropagation()}
                  className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs"
                />
              }
            >
              <Layers className="size-3.5" />
              {formatReference("epic", epic.number)}
            </TooltipTrigger>
            <TooltipContent>{epic.title}</TooltipContent>
          </Tooltip>
        );
      },
    },
    // Only for a project that deploys: anywhere else every row is a dash.
    ...(liveEnabled
      ? {
          live: {
            label: tr("board.table.live"),
            mobile: "badge",
            // The copies running the quest's commits (#E154). A dash says
            // "on no copy whose set is known", never "not live".
            cell: (quest: QuestResource) => {
              const copies = quest.metadata.live ?? [];
              if (copies.length === 0) {
                return <span className="text-muted-foreground">-</span>;
              }
              return (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <span
                        data-testid={`quest-live-${quest.shortId}`}
                        className="inline-flex items-center gap-1 text-xs text-green-600 dark:text-green-400"
                      />
                    }
                  >
                    <Rocket className="size-3.5" />
                    {copies.length}
                  </TooltipTrigger>
                  <TooltipContent className="flex flex-col gap-0.5">
                    {copies.map((copy) => (
                      <span key={`${copy.app}/${copy.env}`}>
                        {copy.dirty
                          ? tr("board.table.live.unverified", {
                              args: [`${copy.app}/${copy.env}`],
                            })
                          : `${copy.app}/${copy.env}`}
                      </span>
                    ))}
                  </TooltipContent>
                </Tooltip>
              );
            },
          },
        }
      : {}),
    linked: {
      label: tr("board.table.linked"),
      // Niche column — starts hidden; users opt in via the column picker.
      defaultHidden: true,
      // ⚠️ `quest.dependsOn` is the predecessor's database id, not its
      // per-project number, and the row carries nothing else about it.
      // This column used to print that id after a `#`, a reference to a
      // quest nobody has, so it now says only that a predecessor exists
      // (epic #32). The quest page names it.
      cell: (quest: QuestResource) =>
        quest.dependsOn ? (
          <Tooltip>
            <TooltipTrigger
              render={
                <span className="text-muted-foreground inline-flex items-center gap-1 text-xs" />
              }
            >
              <Link2 className="size-3.5" />
            </TooltipTrigger>
            <TooltipContent>{tr("board.table.linked.tooltip")}</TooltipContent>
          </Tooltip>
        ) : (
          <span className="text-muted-foreground">-</span>
        ),
    },
    priority: {
      label: tr("board.table.priority"),
      sortable: true,
      mobile: "badge",
      cell: (quest: QuestResource) => {
        const Icon = QUEST_PRIORITY_ICONS[quest.priority];
        return (
          <Badge
            variant="tint"
            tone={QUEST_PRIORITY_TONE[quest.priority]}
            className="capitalize"
          >
            <Icon className="size-3" />
            {quest.priority}
          </Badge>
        );
      },
    },
    // ⚠️ Sorted on `size`, the INTEGER column, not on the label this
    // cell renders. `sort` is passed straight through to `getQuests`
    // and resolved against the entity, so SQL orders 1..5 and XS..XL
    // come out in the right order for free. Sorting the label instead
    // is exactly the mistake that put `optional` above `high` on the
    // kanban board for its whole life: `priority` is a TEXT enum, which
    // is why the questlog has to carry its own order map for it.
    //
    // Hidden by default. The table is already wide, and `size` has had
    // no reader at all since it replaced `difficulty`, so it earns its
    // place in the picker before it earns a permanent column.
    size: {
      label: tr("board.table.size"),
      sortable: true,
      defaultHidden: true,
      mobile: "badge",
      className: "w-20",
      cell: (quest: QuestResource) => {
        const label = formatQuestSize(quest.size);
        return label ? (
          <Badge variant="outline" className="font-mono text-[11px]">
            {label}
          </Badge>
        ) : null;
      },
    },
    area: {
      label: tr("board.table.area"),
      sortable: true,
      mobile: "detail",
      cell: (quest: QuestResource) => (
        <span className="text-xs">{quest.area}</span>
      ),
    },
    createdAt: {
      label: tr("board.table.created"),
      sortable: true,
      mobile: "detail",
      cell: (quest: QuestResource) => (
        <TimeAgo
          value={quest.createdAt}
          className="text-muted-foreground text-xs"
        />
      ),
    },
    updatedAt: {
      label: tr("board.table.updated"),
      sortable: true,
      mobile: "meta",
      cell: (quest: QuestResource) => (
        <TimeAgo
          value={quest.updatedAt}
          className="text-muted-foreground text-xs"
        />
      ),
    },
  };

  // The saved state is read before the table mounts: mounted earlier, it
  // would open on its defaults and never read the saved ones (#Q4417). Until
  // it is in, the same columns and actions draw at once with skeleton rows
  // (#Q4673), rather than an empty area the table pops into a second later.
  // The filter bar, presets rail and selection column are drawn too, so the
  // chrome does not move when the real table replaces this one; their values
  // are the defaults until then, and nothing here is stored.
  if (!preferences.ready) {
    return (
      <div
        data-testid="quests-table"
        className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
      >
        <DataTable<QuestResource, typeof filterFields>
          flat
          className="min-h-0 flex-1"
          data={[]}
          loading
          columns={columns}
          bulkActions={bulkActions}
          filters={{
            fields: filterFields,
            presets: {
              items: presetItems,
              all: {
                label: tr("quest.presets.all"),
                hint: tr("quest.presets.all.hint"),
              },
            },
          }}
          actions={[
            {
              icon: Plus,
              label: tr("project.menu.create-quest"),
              primary: true,
              disabled: true,
              onClick: () => {},
            },
          ]}
          toolbar={<PinnedPromptsButton page="quests" />}
        />
      </div>
    );
  }

  return (
    <div
      data-testid="quests-table"
      className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
    >
      <DataTable<QuestResource, typeof filterFields>
        // Flush with the page under the Quests plate's tabs: no frame, no
        // inset, the table fills the view.
        flat
        // The seed is part of the identity: `initialValues` are captured once
        // per mount, and arriving from a different drill-through link on a
        // route the app is already showing would otherwise change nothing.
        key={`${project.id}:${seedKey}`}
        className="min-h-0 flex-1"
        emptyMessage={tr("common.noResults")}
        // DataTable owns the filter form + toolbar, and persists filter
        // values, column visibility, and sort under this key, in the
        // reader's preferences on the server (#Q4417).
        persistenceKey={persistenceKey}
        persistenceStorage={preferences.storage}
        refreshSignal={reload}
        // Back on the tab, the rows read again (#Q4069): an agent may have
        // finished three quests meanwhile.
        refreshOnFocus
        bulkActions={bulkActions}
        // The table's one primary action, labelled so it is visible (quest
        // #1682): the same sheet the header's create button opens, staying
        // on the list once the quest exists rather than leaving for its page.
        actions={[
          {
            icon: Plus,
            label: tr("project.menu.create-quest"),
            primary: true,
            disabled: !questApi.createQuest.can(),
            onClick: () => setCreating(true),
          },
        ]}
        // ⚠️ `toolbar`, not `actions`: the robot is a dropdown trigger. It
        // shows the prompts pinned on the Quest list (#Q4284), nothing when
        // none is.
        toolbar={<PinnedPromptsButton page="quests" />}
        filters={{
          fields: filterFields,
          /**
           * Every filter on this table is linkable: `?status=todo,in_progress`,
           * `?tag=needs-answer&tagOp=none`, `?search=auth`. DataTable reads
           * every key of the fields once on arrival, operator keys included;
           * a value a schema refuses is dropped, so a stale bookmark lands on
           * the unfiltered list rather than an error page.
           *
           * A link that carries filters replaces the ones the reader stored
           * last time, so a drill-through opens exactly the rows it names.
           *
           * ⚠️ Read-only, and it stays that way. Nothing writes a filter back
           * to the URL; the toolbar's Share item is the only write side. See
           * the `projectQuests` route for the #156 incident that rule comes
           * from.
           */
          fromQuery: true,
          presets: {
            items: presetItems,
            all: {
              label: tr("quest.presets.all"),
              hint: tr("quest.presets.all.hint"),
            },
          },
        }}
        fetch={async ({ page, size, sort, filters: f }) => {
          // Comma-joined, and omitted entirely when empty. An empty list and
          // an absent filter are the same question, and sending `status=`
          // would be a third thing for the endpoint to interpret.
          const list = (values: string[] | undefined): string | undefined =>
            values && values.length > 0 ? values.join(",") : undefined;
          return questApi.getQuests({
            params: { projectId: project.id },
            query: {
              page,
              size,
              sort,
              search: f?.search || undefined,
              status: list(f?.status),
              area: list(f?.area),
              tag: list(f?.tag),
              // Sent as they come: undefined drops the key, and the server
              // reads an operator only beside its value.
              statusOp: f?.statusOp,
              tagOp: f?.tagOp,
              releaseId: list(f?.release),
              epicId: list(f?.epic),
              assignee: f?.assignee,
              priority: list(f?.priority),
              staleDays: f?.stale ? Number(f.stale) : undefined,
              completedDays: f?.completed ? Number(f.completed) : undefined,
              live: f?.live,
              withLive: liveEnabled || undefined,
            },
          });
        }}
        onRowHover={(quest) => {
          if (quest) {
            router.prefetch("projectQuest", {
              params: {
                projectSlug: router.state.params.projectSlug,
                shortId: String(quest.shortId),
              },
            });
          }
        }}
        onRowClick={(quest) =>
          router.push("projectQuest", {
            params: {
              projectSlug: router.state.params.projectSlug,
              shortId: String(quest.shortId),
            },
          })
        }
        columns={columns}
        rowActions={(quest) => [
          // ⚠️ Ahead of the lifecycle moves on purpose. These two are the
          // things done most often from a list - paste a reference into a
          // commit or a prompt, nudge a priority - and neither existed here,
          // so both cost a page load and a trip back (feedback #2010).
          {
            icon: Hash,
            label: tr("board.action.copyId"),
            onClick: async () => {
              // The `#Q12` reference, not the row id. That is the form the
              // whole app speaks: quest titles, `[[#Q12]]` over MCP, and what
              // someone types into a commit message. The row id is a
              // database detail nobody pastes anywhere.
              const reference = formatReference("quest", quest.shortId);
              await writeClipboard(reference, {
                copiedMessage: tr("board.action.copiedId", {
                  args: [reference],
                }),
                errorMessage: tr("board.action.copyIdError"),
              });
            },
          },
          // Between Copy ID and Edit: what is pinned on the Quest view
          // (#Q4284), this row's quest filled in, offered when its arg
          // accepts the quest's status.
          ...pins.rowGroup<QuestResource>("quest", questPromptItem(quest)),
          // Where this quest ships, set from the list. The Release column is
          // hidden by default here, so the menu is often the only place the
          // field is reachable without opening the quest (#Q2098).
          //
          // ⚠️ The rules are `QuestReleaseControl`'s, read out of
          // `releaseRowMenu` rather than restated: only open releases, plus
          // this quest's own current one so a published attachment shows
          // itself instead of reading as lost, and `locked` disabling every
          // entry when that current one is published - the same condition
          // that disables the control's trigger. The server refuses it too.
          //
          // No options means no children, which renders nothing at all: a
          // project with no open release needs no case of its own.
          ...(questApi.updateQuestById.can() &&
          releaseRowMenu(releases, quest.releaseId).options.length > 0
            ? [
                {
                  icon: Flag,
                  label: tr("board.action.setRelease"),
                  children: [
                    ...releaseRowMenu(releases, quest.releaseId).options.map(
                      (release) => ({
                        icon: Flag,
                        label: release.tag ?? release.title,
                        checked: (row: QuestResource) =>
                          row.releaseId === release.id,
                        disabled: () =>
                          busy ||
                          releaseRowMenu(releases, quest.releaseId).locked,
                        onClick: (
                          row: QuestResource,
                          { refresh }: { refresh: () => void },
                        ) =>
                          void setReleaseAction.run(row, release.id, refresh),
                      }),
                    ),
                    {
                      icon: FlagOff,
                      label: tr("board.action.noRelease"),
                      checked: (row: QuestResource) => row.releaseId == null,
                      disabled: () =>
                        busy ||
                        releaseRowMenu(releases, quest.releaseId).locked,
                      onClick: (
                        row: QuestResource,
                        { refresh }: { refresh: () => void },
                      ) => void setReleaseAction.run(row, null, refresh),
                    },
                  ],
                },
              ]
            : []),
          ...(questApi.updateQuestById.can()
            ? [
                {
                  icon: Pencil,
                  label: tr("board.action.editQuest"),
                  // The same drawer the quest page opens, so a priority
                  // change is one gesture rather than a navigation.
                  onClick: () => setEditing(quest),
                },
              ]
            : []),
          // Not on a draft (#E178), which the server refuses to accept: the
          // quest's page marks a loose one ready first, and says so. Nor on a
          // quest assigned to somebody else, theirs to start (#E196): its
          // page offers the takeover, Assign to me.
          ...(!quest.acceptedAt &&
          !quest.draftAt &&
          (!quest.acceptedBy || quest.acceptedBy === auth.user?.id) &&
          questApi.acceptQuest.can()
            ? [
                {
                  icon: Signature,
                  label: tr("board.action.acceptQuest"),
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => accept(quest, ctx),
                },
              ]
            : []),
          ...(!quest.shelvedAt && questApi.shelveQuest.can()
            ? [
                {
                  icon: Archive,
                  label: tr("board.action.shelveQuest"),
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => shelve(quest, ctx),
                },
              ]
            : []),
          ...(quest.shelvedAt && questApi.unshelveQuest.can()
            ? [
                {
                  icon: ArchiveRestore,
                  label: tr("board.action.unshelveQuest"),
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => unshelve(quest, ctx),
                },
              ]
            : []),
          ...(questApi.deleteQuest.can()
            ? [
                {
                  icon: Trash,
                  label: tr("board.action.deleteQuest"),
                  destructive: true,
                  disabled: () => busy,
                  onClick: (
                    _quest: QuestResource,
                    ctx: RowActionContext<QuestResource>,
                  ) => void remove(quest, ctx),
                },
              ]
            : []),
        ]}
      />

      {/* One drawer for the table, opened by whichever row asked, or by the
          toolbar's create action with no row. The same `QuestCreate` the
          quest page edits through, so there is one editor rather than a
          second, thinner one for lists. */}
      <Sheet
        open={editing !== undefined || creating}
        onOpenChange={(open) => {
          if (!open) {
            setEditing(undefined);
            setCreating(false);
          }
        }}
      >
        <SheetContent
          side="right"
          className="flex w-full flex-col gap-0 p-0 data-[side=right]:sm:max-w-[50vw]"
        >
          <SheetHeader className="shrink-0">
            <SheetTitle>
              {editing
                ? tr("quest.create.update")
                : tr("project.menu.create-quest")}
            </SheetTitle>
          </SheetHeader>
          {editing || creating ? (
            <QuestCreate
              project={project}
              quest={editing}
              onSubmit={() => {
                setEditing(undefined);
                setCreating(false);
                setReload((n) => n + 1);
              }}
              // Given, so a created quest lands in the list instead of the
              // sheet navigating to its page: the reader asked for it from
              // the list and is still looking at the list.
              onCreated={() => undefined}
            />
          ) : null}
        </SheetContent>
      </Sheet>
      {pins.dialog}
    </div>
  );
};

export default ProjectQuestsTable;

/**
 * One empty tag list, so the filter's options keep their identity while the
 * tags load.
 */
const NO_TAGS: string[] = [];

/**
 * The presets the rail offers, in its order: the reader's own and what needs
 * them first, then the project's slices, divided by a rule.
 */
const PRESETS: Array<{
  key: QuestPresetKey;
  icon: LucideIcon;
  group: "primary" | "secondary";
  tone?: "danger";
  /**
   * No badge: a number of finished quests asks nothing of the reader.
   */
  quiet?: boolean;
}> = [
  { key: "mine", icon: UserRound, group: "primary" },
  { key: "urgent", icon: Flame, group: "primary", tone: "danger" },
  { key: "open", icon: Inbox, group: "primary" },
  { key: "draft", icon: CircleDashed, group: "primary" },
  { key: "done", icon: CircleCheck, group: "primary", quiet: true },
  {
    key: "asks",
    icon: MessageCircleQuestion,
    group: "secondary",
    tone: "danger",
  },
  { key: "human", icon: Hand, group: "secondary" },
  { key: "stale", icon: Hourglass, group: "secondary" },
  { key: "next", icon: Rocket, group: "secondary" },
];

/**
 * A preset's URL query as this table's filter values: the list filters split
 * on commas, the single-value ones as they are.
 */
const presetValues = (query: QuestPresetQuery) => {
  const list = (value?: string) => (value ? value.split(",") : undefined);
  return {
    status: list(query.status) as QuestStatus[] | undefined,
    priority: list(query.priority) as
      | Array<"optional" | "low" | "medium" | "high">
      | undefined,
    tag: list(query.tag),
    release: list(query.release),
    assignee: query.assignee,
    stale: query.stale as "7" | "14" | "30" | undefined,
    completed: query.completed as "7" | "14" | "30" | undefined,
    epic: list(query.epic),
  };
};
