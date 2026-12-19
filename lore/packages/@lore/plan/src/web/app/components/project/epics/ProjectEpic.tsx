import {
  Button,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
  useDialog,
} from "@alepha/ui";
import { DetailLayout, type DetailTab, useDetailTab } from "@alepha/ui/shell";
import {
  assistantAskAtom,
  currentProjectAtom,
  formatReference,
  ResourceTabRegistry,
  type ResourceTabSubject,
  canInProject,
  LazyProjectActivityPage,
  PinnedPromptsButton,
} from "@lore/core/web";
import {
  isRefresh,
  liveRefresh,
  useAction,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useI18n } from "alepha/react/i18n";
import { useRouter } from "alepha/react/router";
import {
  ClipboardCheck,
  FileText,
  History,
  Pencil,
  SquareCheckBig,
  Workflow,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import type { EpicController } from "../../../../../api/controllers/EpicController.ts";
import type { EpicReviewController } from "../../../../../api/controllers/EpicReviewController.ts";
import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { EpicResource } from "../../../../../api/schemas/epicResourceSchema.ts";
import type { EpicReviewAnswer } from "../../../../../api/schemas/epicReviewAnswerSchema.ts";
import type { EpicReviewItemResource } from "../../../../../api/schemas/epicReviewItemResourceSchema.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { currentEpicAtom } from "../../../atoms/currentEpicAtom.ts";
import { currentEpicCountAtom } from "../../../atoms/currentEpicCountAtom.ts";
import { useQuestMutations } from "../../shared/useQuestMutations.ts";
import { epicPromptItem } from "../prompts/epicPromptItem.ts";
import EpicBlockedIcon from "./EpicBlockedIcon.tsx";
import EpicCreateSheet from "./EpicCreateSheet.tsx";
import EpicMoreMenu from "./EpicMoreMenu.tsx";
import { epicBlockedBy } from "./epicStatus.ts";
import EpicStatusControl from "./EpicStatusControl.tsx";
import ProjectEpicAside from "./ProjectEpicAside.tsx";
import ProjectEpicDescription from "./ProjectEpicDescription.tsx";
import ProjectEpicFlow from "./ProjectEpicFlow.tsx";
import ProjectEpicQuests from "./ProjectEpicQuests.tsx";
import ProjectEpicReview from "./ProjectEpicReview.tsx";
import { useEpicAiContext } from "./useEpicAiContext.ts";

export interface ProjectEpicProps {
  epic: EpicResource;
}

/**
 * The page's own tabs, then any a module registered for epics (Knowledge's
 * `folios`), by their own key.
 */
type TabKey =
  | "overview"
  | "quests"
  | "flow"
  | "review"
  | "activity"
  | (string & {});

/**
 * The Epic detail page (route `projectEpic`, `/epics/:epicNumber`), composed
 * on `@alepha/ui`'s shared `DetailLayout`: an identity aside beside a tabbed
 * right column.
 *
 * It was four zones stacked in one scrolling column until the shell was
 * shared. The four survive as the four tabs, but two of them changed shape
 * in the move: the status BADGE went to the aside while its transition verbs
 * went to the toolbar (`EpicStatusControl` renders only the verbs now), and
 * the dependency flow left the bottom of the Quests card for a tab of its
 * own.
 *
 * `useDetailTab` binds the selection to `?tab=`, so "that epic's flow" is a
 * shareable link, and it writes with `replaceState` so walking the tabs does
 * not bury the page the reader arrived from.
 *
 * Quests are not part of `epicResourceSchema`, so they are a query keyed on
 * the epic (#E59, rule 7): `["quests", projectId, { epicId }]`. Folios are
 * Knowledge's tab, registered on `ResourceTabRegistry` (#E75, #Q2624), with
 * its own `["folios", projectId, { epicId }]`. Every attach and detach
 * invalidates its key, so the picker, the tables and the aside's
 * derived rows never show stale membership, and a switch to another epic
 * never shows the previous one's rows while the new ones load.
 */
const ProjectEpic = (props: ProjectEpicProps) => {
  const { tr } = useI18n();
  const dialog = useDialog();
  const epicApi = useClient<EpicController>();
  const questApi = useClient<QuestController>();
  const reviewApi = useClient<EpicReviewController>();
  const registeredTabs = useInject(ResourceTabRegistry).tabs("epic");
  const [project] = useStore(currentProjectAtom);
  const router = useRouter();
  const [tab, setTab] = useDetailTab<TabKey>("overview");
  const alepha = useAlepha();
  const queries = useQueryClient();
  const questMutations = useQuestMutations();

  const [epic, setEpic] = useState<EpicResource>(props.epic);
  const [editOpen, setEditOpen] = useState(false);

  // The router can hand this page another epic without remounting it (a
  // link from one epic to the next), so the local copy follows the prop when
  // the id changes. During render, so no frame shows the previous epic.
  const [seenEpicId, setSeenEpicId] = useState(props.epic.id);
  if (props.epic.id !== seenEpicId) {
    setSeenEpicId(props.epic.id);
    setEpic(props.epic);
  }

  /**
   * Keep the sidebar's draft-epic badge honest when the status changes
   * here rather than on the list.
   *
   * Marking an epic ready takes it off that badge and sending it back to
   * draft puts it on again, and both happen on this page. `ProjectEpics`
   * recounts from `getEpics` on every fetch, but that only helps once the
   * user navigates back to the list.
   *
   * A delta, not a count: this page knows one epic, never the project total.
   * Read through `store.get` instead of `useStore` so the badge stays
   * write-only here, exactly as it is in the list. The only edges that cross
   * `draft` are the two hand-set ones (#Q2223), so the delta is minus one
   * leaving it, plus one entering it, and nothing otherwise. Kept as a
   * comparison rather than a literal so a response that echoes the same
   * status moves the badge by nothing.
   *
   * The same crossing moves the epic's quests' draft (#Q4373): marked
   * ready, its drafts become to do, and back to draft, its to-do quests
   * drafts. So every quest read of the project is stale, this page's
   * included, and the sidebar's open-quest badge is recounted, as the
   * board does after its own "mark the epic ready". `refreshCount`
   * swallows its failure, so nothing is left to await.
   */
  const applyStatusChange = (updated: EpicResource) => {
    const wasDraft = epic.status === "draft";
    const isDraft = updated.status === "draft";
    if (wasDraft !== isDraft) {
      const current = alepha.store.get(currentEpicCountAtom)?.count ?? 0;
      alepha.store.set(currentEpicCountAtom, {
        count: Math.max(0, current + (isDraft ? 1 : -1)),
      });
      queries.invalidate(["quests", epic.projectId]);
      void questMutations.refreshCount();
    }
    setEpic(updated);
  };

  // The page keeps itself current (#Q3860), as the quest page does: the
  // epic and its quests are read again on a tab return, and every 15 s while
  // the epic is in progress and the page visible. Never while the edit sheet
  // is open, and a read that lands then waits for it to close. The epic's
  // key is seeded by the route loader, so the first paint asks nothing.
  const refresh = liveRefresh(epic.status === "in_progress");
  const latest = useQuery(
    {
      key: ["epic", epic.projectId, epic.number],
      enabled: !editOpen,
      initialData: props.epic,
      ...refresh,
      handler: () =>
        epicApi.getEpicByNumber({
          params: { projectId: epic.projectId, number: epic.number },
        }),
      onError: () => {},
    },
    [epicApi, epic.projectId, epic.number],
  ).data;
  const [seenLatest, setSeenLatest] = useState(latest);
  // What a refresh replaced, for the store writes the effect below makes.
  const [refreshed, setRefreshed] = useState<{
    epic: EpicResource;
    from: EpicResource["status"];
  }>();
  if (latest && latest !== seenLatest && !editOpen) {
    setSeenLatest(latest);
    if (latest.id === epic.id && isRefresh(latest, epic)) {
      setEpic(latest);
      setRefreshed({ epic: latest, from: epic.status });
    }
  }
  // The store follows a refresh, in an effect since these are writes: the
  // breadcrumb leaf reads `currentEpicAtom`, and the sidebar's draft badge
  // moves when someone else readied the epic, as `applyStatusChange` does
  // for a change made here.
  useEffect(() => {
    if (!refreshed) return;
    const wasDraft = refreshed.from === "draft";
    const isDraft = refreshed.epic.status === "draft";
    if (wasDraft !== isDraft) {
      const count = alepha.store.get(currentEpicCountAtom)?.count ?? 0;
      alepha.store.set(currentEpicCountAtom, {
        count: Math.max(0, count + (isDraft ? 1 : -1)),
      });
    }
    if (alepha.store.get(currentEpicAtom)?.id === refreshed.epic.id) {
      alepha.store.set(currentEpicAtom, refreshed.epic);
    }
  }, [alepha, refreshed]);

  const questsKey = ["quests", project?.id, { epicId: epic.id }];

  // The epic's own quest set: shelved quests and drafts included.
  // `epic: epic.id` on `getQuests` scopes to this epic AND keeps its drafts
  // (see `QuestController.questListWhere`) — the default status filter
  // still excludes shelved quests, so a second call with
  // `status: "shelved"` fills the rest.
  //
  // ⚠️ The answer carries the epic it was read for. `keepPreviousData` keeps
  // the rows on screen while an attach re-reads them, and it would also keep
  // them across a switch to another epic; the id check below is what refuses
  // the second.
  const questsQuery = useQuery(
    {
      key: questsKey,
      enabled: !!project && !editOpen,
      keepPreviousData: true,
      ...refresh,
      handler: async () => {
        const projectId = project?.id as number;
        const [rest, shelved] = await Promise.all([
          questApi.getQuests({
            params: { projectId },
            query: { epic: epic.id, size: 100 },
          }),
          questApi.getQuests({
            params: { projectId },
            query: { epic: epic.id, status: "shelved", size: 100 },
          }),
        ]);
        return {
          epicId: epic.id,
          items: [...rest.content, ...shelved.content],
        };
      },
    },
    [questApi, project?.id, epic.id],
  );

  // `null` means "not loaded yet" — either still in flight or the last
  // fetch failed. Only a successfully resolved `[]` means "confirmed
  // empty": the tab bodies must not render an empty state on `null`, or a
  // failed reload reads as an epic with nothing in it.
  const quests: QuestResource[] | null =
    questsQuery.data?.epicId === epic.id ? questsQuery.data.items : null;
  useEpicAiContext(epic, quests);

  // One `useAction` per write. A refusal is the server's sentence, toasted by
  // the root `ActionErrorToaster`; the two detach confirmations live in their
  // handlers, so backing out sends nothing.
  const attachQuestAction = useAction<[questId: number], void>(
    {
      handler: async (_ctx, questId) => {
        setEpic(
          await epicApi.attachQuest({
            params: { id: epic.id },
            body: { questId },
          }),
        );
      },
      invalidates: [questsKey],
    },
    [epicApi, epic.id],
  );

  /**
   * A quest the Quests tab's create sheet just made. `createQuest` has no
   * epic field of its own (`EpicController` owns that mutation), so this is
   * the attach as a second call, the way MCP's `quest_create` files an
   * `epic_number`. And like there, a failed attach deletes the quest rather
   * than leave an unlinked one in the backlog: the reader asked for a quest
   * IN this epic, and a half-done create is worse than none.
   */
  const createdQuestAction = useAction<[quest: QuestResource], void>(
    {
      handler: async (_ctx, quest) => {
        try {
          setEpic(
            await epicApi.attachQuest({
              params: { id: epic.id },
              body: { questId: quest.id },
            }),
          );
        } catch (error) {
          // The cleanup is best effort: the attach's own refusal is what the
          // reader needs to read, so it is the one rethrown.
          await questApi
            .deleteQuest({ params: { id: quest.id } })
            .catch(() => undefined);
          throw error;
        }
      },
      invalidates: [questsKey],
    },
    [epicApi, questApi, epic.id],
  );

  const detachQuestAction = useAction<[quest: QuestResource], void>(
    {
      handler: async (_ctx, quest) => {
        const ok = await dialog.confirm({
          title: tr("epic.quests.detach.title"),
          description: tr("epic.quests.detach.confirm", {
            args: [quest.title],
          }),
          confirmLabel: tr("epic.quests.detach"),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) return;
        setEpic(
          await epicApi.detachQuest({
            params: { id: epic.id, questId: quest.id },
          }),
        );
      },
      invalidates: [questsKey],
    },
    [epicApi, epic.id, dialog, tr],
  );

  // The epic's reviews (#E121): what the Review tab lists and counts. Keyed
  // on the epic, and refreshed by every answer.
  const reviewsKey = ["epic-reviews", project?.id, { epicId: epic.id }];
  const reviewsQuery = useQuery(
    {
      key: reviewsKey,
      enabled: !!project,
      // A refetch never empties the tab (#Q4510): the reviews it has stay
      // drawn while the new ones load.
      keepPreviousData: true,
      handler: async () => ({
        epicId: epic.id,
        result: await reviewApi.getEpicReviews({ params: { id: epic.id } }),
      }),
    },
    [reviewApi, project?.id, epic.id],
  );
  const reviews =
    reviewsQuery.data?.epicId === epic.id ? reviewsQuery.data.result : null;

  /**
   * Answer, pick, waive or overturn one review item. The reviews and the
   * epic are read back after, so its `openQuestions`, which the ready
   * confirm reads, follows. The reviews are written into their key rather
   * than invalidated (#Q4510): an invalidation emptied the key, and the tab
   * with it, until the refetch landed, which flickered the whole tab.
   */
  const answerAction = useAction<
    [number: number, answer: EpicReviewAnswer],
    void
  >(
    {
      handler: async (_ctx, number, answer) => {
        await reviewApi.answerEpicReviewItem({
          params: { id: epic.id, number },
          body: answer,
        });
        const [result, updated] = await Promise.all([
          reviewApi.getEpicReviews({ params: { id: epic.id } }),
          epicApi.getEpicByNumber({
            params: { projectId: epic.projectId, number: epic.number },
          }),
        ]);
        queries.setData(reviewsKey, { epicId: epic.id, result });
        setEpic(updated);
      },
    },
    [reviewApi, epicApi, epic.id, epic.projectId, epic.number],
  );
  // The item being answered, the only one that shows it (#Q4510), and the
  // answers in order: one given while another is in flight waits for it
  // rather than being dropped.
  const [answering, setAnswering] = useState<{
    number: number;
    answer: EpicReviewAnswer;
  }>();
  const answerChain = useRef<Promise<void>>(Promise.resolve());
  // An item already answered or waiting its turn takes no second answer: a
  // double click would queue one the server then refuses.
  const queued = useRef(new Set<number>());
  const answerItem = (number: number, given: EpicReviewAnswer) => {
    if (queued.current.has(number)) return;
    queued.current.add(number);
    const previous = answerChain.current;
    answerChain.current = (async () => {
      await previous;
      setAnswering({ number, answer: given });
      await answerAction.run(number, given);
      setAnswering(undefined);
      queued.current.delete(number);
    })();
  };
  // "Discuss with Lore" opens a read-only conversation with Lore (#Q5718)
  // without recording an answer or mutating the epic.
  const [ask] = useStore(assistantAskAtom);
  const discussItem = (item: EpicReviewItemResource) => {
    const context = item.context?.trim()
      ? `\n\n${tr("epic.review.discuss.context")}:\n${item.context.trim()}`
      : "";
    const options =
      item.suggestions.length > 0
        ? `\n\n${tr("epic.review.discuss.options")}:\n${item.suggestions
            .map((suggestion, index) => {
              const letter = String.fromCharCode(65 + index);
              const cost = suggestion.cost ? ` (${suggestion.cost})` : "";
              const rec =
                item.recommended === index
                  ? ` [${tr("epic.review.recommended")}]`
                  : "";
              return `- ${letter}. ${suggestion.label}${cost}${rec}`;
            })
            .join("\n")}`
        : "";
    const current = alepha.store.get(assistantAskAtom);
    alepha.store.set(assistantAskAtom, {
      ...current,
      request: {
        id: crypto.randomUUID(),
        message: tr("epic.review.discuss.message", {
          args: [
            formatReference("epic", epic.number),
            String(item.number),
            item.title,
            `${context}${options}`,
          ],
        }),
      },
    });
  };

  // Page-wide: every membership control waits while any write runs, since
  // `run()` drops a call made while its own is in flight.
  const busy =
    attachQuestAction.loading ||
    createdQuestAction.loading ||
    detachQuestAction.loading;

  // Every tab another module adds here, with its count. One hook per
  // registered tab, legal because the registry is frozen before the first
  // render (see `ResourceTabRegistry`).
  const subject: ResourceTabSubject = {
    projectId: project?.id ?? 0,
    id: epic.id,
    number: epic.number,
    writable: canInProject(project, "epic:write"),
  };
  const linked = registeredTabs.map((tab) => ({
    tab,
    ...tab.useCollection(subject),
  }));

  if (!project) {
    return null;
  }

  const blockedBy = epicBlockedBy(epic);

  // A count is shown only once its collection has actually resolved —
  // `null` renders the bare label rather than a confident "0".
  const tabs: DetailTab[] = [
    {
      value: "overview",
      icon: FileText,
      label: tr("epic.tab.overview"),
    },
    {
      value: "quests",
      icon: SquareCheckBig,
      label: tr("epic.tab.quests"),
      // `count`, not folded into the label: the segmented control colours it
      // from the segment's own state, and a `text-muted-foreground` written
      // here was unreadable on the active tab against the thumb.
      count: quests?.length,
    },
    {
      value: "flow",
      icon: Workflow,
      label: tr("epic.tab.flow"),
    },
    {
      value: "review",
      icon: ClipboardCheck,
      label: tr("epic.tab.review"),
      // The open questions, once the reviews have loaded.
      count: reviews?.openQuestions,
    },
    ...linked.map((it) => ({
      value: it.tab.key,
      icon: it.tab.icon,
      label: tr(it.tab.labelKey),
      count: it.count,
    })),
    {
      value: "activity",
      icon: History,
      label: tr("epic.tab.activity"),
    },
  ];

  return (
    <DetailLayout
      aside={
        <ProjectEpicAside epic={epic} quests={quests} onChange={setEpic} />
      }
      tabs={tabs}
      tab={tab}
      onTabChange={(v) => setTab(v as TabKey)}
      actions={
        <>
          {/* The prompts pinned on the Epic view (#Q4284), the epic filled
              in, each shown when its arg accepts the epic's status, with
              work-epic blocked while a predecessor is incomplete (#Q5411). */}
          <PinnedPromptsButton page="epic" item={epicPromptItem(epic, tr)} />
          {/* Only while the plan is still open (#Q2353): a started or
              completed epic's plan is frozen, and the page stops offering to
              edit it. The server still accepts a title or description
              change in every status, which agents rely on to link an
              outcome from a completed epic, so this hides a button and
              refuses nothing. */}
          {epicApi.updateEpic.can() &&
            (epic.status === "draft" || epic.status === "ready") && (
              // Icon only and minimal, like the robot and the "…" beside
              // it (#Q4509): the pencil says what it does, the tooltip and
              // the label name it.
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      variant="minimal"
                      size="icon"
                      aria-label={tr("epic.edit")}
                      data-testid="epic-edit"
                      onClick={() => setEditOpen(true)}
                    />
                  }
                >
                  <Pencil className="size-4" />
                </TooltipTrigger>
                <TooltipContent>{tr("epic.edit")}</TooltipContent>
              </Tooltip>
            )}
          {/* Waiting on its predecessor (#Q4509): a lock whose card says
              why and links to the epic that blocks it. Only before the
              start, which is the one thing the predecessor holds back. */}
          {blockedBy !== undefined &&
            (epic.status === "draft" || epic.status === "ready") && (
              <EpicBlockedIcon
                blockedBy={blockedBy}
                landing={epic.dependsOnStatus === "landing"}
                href={router.path("projectEpic", {
                  params: {
                    projectSlug: project.slug,
                    epicNumber: String(blockedBy),
                  },
                })}
              />
            )}
          <EpicStatusControl
            epic={epic}
            onChange={applyStatusChange}
            onReview={() => setTab("review")}
          />
          <EpicMoreMenu
            epic={epic}
            onChange={applyStatusChange}
            onDeleted={() => {
              if (!project) return;
              void router.push("projectEpics", {
                params: { projectSlug: project.slug },
              });
            }}
            invalidates={[
              questsKey,
              ["quests", project?.id],
              ["epics", project?.id],
            ]}
          />
        </>
      }
    >
      {tab === "overview" && <ProjectEpicDescription epic={epic} />}

      {tab === "quests" && (
        <ProjectEpicQuests
          projectId={project.id}
          epic={epic}
          quests={quests}
          busy={busy}
          onAttach={(questId) => void attachQuestAction.run(questId)}
          onDetach={(quest) => void detachQuestAction.run(quest)}
          onCreated={async (quest) => {
            await createdQuestAction.run(quest);
          }}
        />
      )}

      {tab === "flow" && (
        <ProjectEpicFlow
          quests={quests}
          // Editing a quest from the flow's dialog has to land in the same
          // list the board is drawn from, or the card behind the dialog keeps
          // showing the version it was opened with.
          //
          // Written into the query's cache rather than re-read: the dialog
          // already holds the server's answer.
          onQuestChange={(updated) => {
            const current = questsQuery.data;
            if (current?.epicId !== epic.id) return;
            queries.setData(questsKey, {
              ...current,
              items: current.items.map((q) =>
                q.id === updated.id ? updated : q,
              ),
            });
          }}
        />
      )}

      {tab === "review" && (
        <ProjectEpicReview
          epicId={epic.id}
          reviews={reviews}
          writable={
            reviewApi.answerEpicReviewItem.can() &&
            (epic.status === "draft" || epic.status === "ready")
          }
          answering={answering}
          onAnswer={answerItem}
          {...(ask.available ? { onDiscuss: discussItem } : {})}
          discussBusy={ask.busy === true}
        />
      )}

      {linked.map(
        (it) =>
          tab === it.tab.key && (
            <it.tab.component key={it.tab.key} subject={subject} />
          ),
      )}

      {tab === "activity" && (
        <LazyProjectActivityPage
          resource={{ type: "epic", id: String(epic.number) }}
          persistenceKey={`lor.activity.${project.id}.epic.${epic.number}`}
        />
      )}

      {/* Beside the tab bodies, not inside one: a Sheet portals out anyway,
          and nesting it in `children` would unmount it on a tab switch. */}
      <EpicCreateSheet
        projectId={project.id}
        epic={epic}
        open={editOpen}
        onOpenChange={setEditOpen}
        onSubmit={(saved) => {
          setEditOpen(false);
          setEpic(saved);
          // The breadcrumb leaf reads the atom, not this component's state,
          // so a rename has to be written back or the header keeps the old
          // title until the next navigation.
          alepha.store.set(currentEpicAtom, saved);
        }}
      />
    </DetailLayout>
  );
};

export default ProjectEpic;
