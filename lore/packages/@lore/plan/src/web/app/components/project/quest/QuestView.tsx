import { Badge, Button, useDialog } from "@alepha/ui";
import {
  currentProjectAtom,
  displayName,
  CollapsibleBlock,
  formatReference,
  preloadMarkdownEditor,
  PinnedPromptsButton,
  useProjectUsers,
} from "@lore/core/web";
import { DateTimeProvider } from "alepha/datetime";
import {
  useAction,
  isRefresh,
  liveRefresh,
  useAlepha,
  useClient,
  useInject,
  useQuery,
  useQueryClient,
  useStore,
} from "alepha/react";
import { useAuth } from "alepha/react/auth";
import { useI18n } from "alepha/react/i18n";
import { Link, useRouter } from "alepha/react/router";
import {
  ArrowLeft,
  CalendarClock,
  FileText,
  GitPullRequestArrow,
  ListChecks,
  Paperclip,
  PlayCircle,
  Signature,
  CircleCheck,
  UserPlus,
} from "lucide-react";
import { useEffect, useState } from "react";

import type { QuestController } from "../../../../../api/controllers/QuestController.ts";
import type { QuestResource } from "../../../../../api/schemas/questResourceSchema.ts";
import { currentQuestAtom } from "../../../atoms/currentQuestAtom.ts";
import { useConfirmMarkLanded } from "../../shared/useConfirmMarkLanded.ts";
import { useQuestMutations } from "../../shared/useQuestMutations.ts";
import { useCurrentEpicRefs } from "../epics/useCurrentEpicRefs.ts";
import { questPromptItem } from "../prompts/questPromptItem.ts";
import {
  QUEST_ACCEPT_GATE_LABEL_KEYS,
  questAcceptGate,
} from "./questAcceptGate.ts";
import QuestAttachments from "./QuestAttachments.tsx";
import {
  QUEST_STATUS_ICON,
  QUEST_STATUS_LABEL_KEYS,
  QUEST_STATUS_TONE,
} from "./questChips.ts";
import QuestCompletionDialog from "./QuestCompletionDialog.tsx";
import QuestDescription from "./QuestDescription.tsx";
import QuestDiscussion from "./QuestDiscussion.tsx";
import { QuestDueDate } from "./questDueDate.ts";
import QuestHoldDialog from "./QuestHoldDialog.tsx";
import type { QuestStatusMoves } from "./questStatusMoves.ts";
import QuestViewFeedbackBadge from "./QuestViewFeedbackBadge.tsx";
import QuestViewObjectives from "./QuestViewObjectives.tsx";
import QuestViewQuestline from "./QuestViewQuestline.tsx";
import QuestViewRail from "./QuestViewRail.tsx";
import QuestViewUntrusted from "./QuestViewUntrusted.tsx";
import { useQuestAiContext } from "./useQuestAiContext.ts";

export interface QuestViewProps {
  quest: QuestResource;
  /**
   * Which mount this is.
   *
   * - `page` is the quest route at `/:projectSlug/quests/:shortId`.
   * - `card` is the kanban board's sheet, at half the viewport's width: one
   *   narrow column, everything stacked, the back arrow doubling as the only
   *   way out.
   * - `dialog` is the questline map's popup, up to 1400px wide. It is a
   *   PREVIEW, and that is what separates it from `card`: it is the only
   *   mount whose subject has a page of its own one click away, so its
   *   title is a link there, it closes with an X rather than an arrow, and
   *   it carries Edit (in its rail) but none of the lifecycle verbs. Accepting or
   *   completing a quest from a popup over a map is a decision that wants
   *   the quest in front of you, not a card you opened to glance at.
   *
   * Nothing folds behind an overflow menu any more: the only section that
   * ever did was the completion summary, which is now an entry in the
   * Discussion feed on both mounts. Defaults to `page` because the route
   * loader hands this component its props and has nowhere to pass a context;
   * every other mount is explicit.
   */
  context?: QuestViewContext;
  onClose?: () => void;
  onQuestChange?: (quest: QuestResource) => void;
}

/**
 * Stateless, so one instance serves every mount.
 */
const dueDate = new QuestDueDate();

const QuestView = (props: QuestViewProps) => {
  const alepha = useAlepha();
  const questApi = useClient<QuestController>();
  const questMutations = useQuestMutations();
  const router = useRouter();
  const { tr, l } = useI18n();
  const dialog = useDialog();
  const dt = useInject(DateTimeProvider);
  const [showDialog, setShowDialog] = useState(false);
  const [showCompleteDialog, setShowCompleteDialog] = useState(false);
  const [showHoldDialog, setShowHoldDialog] = useState(false);
  const [quest, setQuest] = useState<QuestResource>(props.quest);

  // Mirror the prop into local state, which the inline editors then mutate.
  // Re-seeded during render on a prop change rather than from an effect.
  const [seededQuest, setSeededQuest] = useState(props.quest);
  if (props.quest !== seededQuest) {
    setSeededQuest(props.quest);
    setQuest(props.quest);
  }
  useQuestAiContext(quest);

  // The Discussion's composer is a `LoreEditor` now (#Q2014), so the
  // CodeMirror chunk is needed on this page where the read-only description
  // never asked for it. Warmed on mount rather than paid at the first click
  // in the composer, the same way `FolioWorkspaceShell` warms it.
  useEffect(() => {
    preloadMarkdownEditor();
  }, []);

  // Pull predecessor + dependents whenever the quest identity flips
  // (route change or duplicate spawn). Cheap — at most a few rows.
  //
  // A `useQuery` keyed on the quest (#E59, #Q2328), quiet on failure: the
  // questline is context around the quest, and a quest page without it is
  // still the quest page.
  const questline =
    useQuery(
      {
        key: ["quest-line", quest.id],
        staleTime: [30, "seconds"],
        handler: () => questApi.getQuestLine({ params: { id: quest.id } }),
        onError: () => {},
      },
      [questApi, quest.id],
    ).data ?? NO_QUESTLINE;

  // The page keeps itself current (#Q3860): a tab return reads the quest
  // again, and an in-progress quest is read every 15 s while visible, so an
  // agent ticking objectives or completing it shows without F5. The page
  // mount only: the board's sheet and the questline popup are glances.
  //
  // Keyed `["quest", projectId, shortId]`, which the route loader seeds, so
  // the first paint is the loader's quest and no request follows it.
  //
  // ⚠️ Never over an edit: while the edit sheet, the completion dialog or a
  // comment draft is open the query is disabled, so neither the poll nor the
  // tab-return read sends anything, and a read already in flight is held
  // back until the edit closes, so nothing being typed is replaced.
  const [drafting, setDrafting] = useState(false);
  const editing =
    showDialog || showCompleteDialog || showHoldDialog || drafting;
  const queries = useQueryClient();
  const refresh = liveRefresh(quest.metadata.status === "in_progress");
  const latest = useQuery(
    {
      key: ["quest", quest.projectId, quest.shortId],
      enabled: (props.context ?? "page") === "page" && !editing,
      initialData: props.quest,
      ...refresh,
      handler: () =>
        questApi.getQuestByShortId({
          params: { projectId: quest.projectId, shortId: quest.shortId },
        }),
      // Quiet: a missed refresh leaves the page as it was, which is fine.
      onError: () => {},
      // A comment does not move the quest's `updatedAt`, so the thread is
      // read again with each refresh rather than on a timer of its own.
      onSuccess: () => queries.invalidate(["quest-comments", quest.id]),
    },
    [questApi, quest.projectId, quest.shortId],
  ).data;
  const [appliedLatest, setAppliedLatest] = useState(latest);
  if (
    (props.context ?? "page") === "page" &&
    latest &&
    latest !== appliedLatest &&
    !editing &&
    latest.id === quest.id
  ) {
    setAppliedLatest(latest);
    if (isRefresh(latest, quest)) {
      setQuest(latest);
    }
  }
  // The breadcrumb and the route read `currentQuestAtom`: it follows a
  // refreshed quest. In an effect, since it is a store write.
  useEffect(() => {
    if ((props.context ?? "page") !== "page" || !appliedLatest) return;
    const current = alepha.store.get(currentQuestAtom);
    if (current?.id !== appliedLatest.id) return;
    if (isRefresh(appliedLatest, current)) {
      alepha.store.set(currentQuestAtom, appliedLatest);
    }
  }, [alepha, appliedLatest, props.context]);

  const [project] = useStore(currentProjectAtom);
  // Read fresh, not the loader's snapshot (#Q3759): an epic readied after
  // the project was entered still read as `draft` there, and Accept stayed
  // withheld on a quest the server would accept.
  const epics = useCurrentEpicRefs();

  // The epic phase gate (epic #31): a quest can be accepted only while its
  // epic is active, and this page reaches a draft epic's quest by direct
  // URL, where the backlog's own gate never applied. The refs the project
  // route already holds carry the epic's status, so Accept can say why it
  // is withheld instead of answering 400.
  const questEpic =
    quest.epicId != null
      ? epics?.find((e) => e.id === quest.epicId)
      : undefined;
  // ⚠️ The condition itself lives in `questAcceptGate`, shared with the two
  // quest tables, and it answers a CODE rather than a sentence: a pure
  // helper cannot call `tr`, and duplicating the key mapping is exactly the
  // drift the extraction prevents. The mapping stays here, once.
  const withheldReason = questAcceptGate(quest, epics);
  const acceptWithheld =
    withheldReason && questEpic
      ? tr(QUEST_ACCEPT_GATE_LABEL_KEYS[withheldReason], {
          args: [String(questEpic.number)],
        })
      : undefined;

  const context: QuestViewContext = props.context ?? "page";

  // The status chip. Same four colours the quest table's dot uses, so a
  // status reads identically in the list and on the quest.
  const statusLabel = tr(QUEST_STATUS_LABEL_KEYS[quest.metadata.status]);
  // Tone rather than classes: the hue now lives in `@alepha/ui`'s Badge and
  // the meaning-to-tone map is shared with the quest table, so a status
  // cannot look like one thing in the list and another here.
  const statusTone = QUEST_STATUS_TONE[quest.metadata.status];
  // The status's own glyph, as the feedback page's chip wears it, so a
  // draft's dashed circle survives monochrome (#Q4195, #E178).
  const StatusIcon = QUEST_STATUS_ICON[quest.metadata.status];

  // The due chip. Weekday only while the date is close enough for a weekday
  // to be unambiguous; past a week "Friday" could be any of several, so it
  // becomes a real date. Amber until it is overdue, then destructive.
  //
  // The rule itself lives in `QuestDueDate` because the board card renders
  // the same thing: two surfaces disagreeing about whether one quest is
  // overdue is the failure that extraction prevents.
  const dueChip = quest.dueAt
    ? (() => {
        const due = dueDate.describe(quest.dueAt, dt);
        return (
          <Badge variant="tint" tone={due.overdue ? "danger" : "warning"}>
            <CalendarClock className="size-3" />
            {tr("quest.view.due", {
              args: [
                l(quest.dueAt, { date: due.dateFormat }),
                String(dt.of(quest.dueAt).fromNow()),
              ],
            })}
          </Badge>
        );
      })()
    : null;

  const updateQuest = (updated: QuestResource) => {
    setQuest(updated);
    queries.setData(["quest", updated.projectId, updated.shortId], updated);
    queries.invalidate(["quest-line"]);
    props.onQuestChange?.(updated);
  };

  const answeredAction = useAction<[], void>(
    {
      handler: async () => {
        updateQuest(await questApi.getQuestById({ params: { id: quest.id } }));
      },
    },
    [questApi, quest.id],
  );

  /**
   * The header arrow. The breadcrumb walks *up*; this walks *back*.
   *
   * `props.onClose` first, which is how each mount names its own way out:
   * the questline dialog supplies its own dismiss.
   *
   * On the page mount there is no `onClose`, so `canGoBack` decides — read
   * here rather than during render, since this component renders on the
   * server too, where there is no history — and the quest list is the
   * fallback for a deep link, a refresh, or an arrival from outside.
   */
  const handleBack = () => {
    if (props.onClose) {
      props.onClose();
      return;
    }
    if (router.canGoBack) {
      void router.back();
      return;
    }
    if (project) {
      void router.push("projectQuests", {
        params: { projectSlug: project.slug },
      });
    }
  };

  /*
   * The title's own text, shared by the two elements that can carry it: a
   * plain span on the page and the kanban card, an anchor in the dialog.
   * One definition, so the id and its muted separator cannot drift apart
   * between the mounts.
   */
  // The title alone: the reference sits in the chip row above it.
  const titleContent = <>{quest.title}</>;
  /*
   * The same text as a plain string, for the `title` attribute the two
   * elements carry. Every mount truncates - 28px on the page, 18px on the
   * card and in the dialog - so a long title is cut with no way to read the
   * rest, and this quest's own title was the example in the report.
   *
   * Beside `titleContent` and built from the same two values for the same
   * reason that exists: the tooltip and the rendered line must not come to
   * disagree about what the quest is called.
   */
  const titleText = `${formatReference("quest", quest.shortId)} - ${quest.title}`;

  /**
   * Writes a quest a lifecycle verb answered with into the page and into
   * `currentQuestAtom`, which the breadcrumb and the route read.
   */
  const applyLifecycle = (updated: QuestResource) => {
    updateQuest(updated);
    alepha.store.set(currentQuestAtom, updated);
  };

  // The lifecycle verbs, one `useAction` each (#E59, #Q2328). Each runs
  // `useQuestMutations`, which keeps rejecting (#E59 rule 2), inside its
  // handler with its confirmation and its follow-ups, so a refusal is toasted
  // once by the root `ActionErrorToaster` and nothing after it runs. They
  // were unhandled rejections before: a refused shelve said nothing at all.

  /**
   * Unassign (`unassignQuest`, called `abandonQuest` until #Q2269). It
   * clears `acceptedAt` / `acceptedBy` / the kanban column / the reminders
   * and pushes an `unassigned` history event — it has never deleted
   * anything, so the label and the trash icon both promised the wrong
   * thing. Deletion lives in the quest table's row actions.
   */
  const unassignAction = useAction<[], void>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("quest.view.unassign.title"),
          description: tr("quest.view.unassign.confirm"),
          confirmLabel: tr("quest.view.unassign.confirmButton"),
          cancelLabel: tr("common.cancel"),
          destructive: true,
        });
        if (!ok) return;

        updateQuest(await questMutations.unassign(quest.id));
        // Deliberately stays put. Unassigning releases the quest, it does not
        // remove it, so navigating back to the list read as "that is gone"
        // for something still sitting right there with its assignee cleared.
      },
    },
    [questMutations, quest.id, dialog, tr, props.onQuestChange],
  );

  const shelveAction = useAction<[], void>(
    {
      handler: async () => {
        // Shelving a quest others depend on leaves them blocked with no
        // path forward — call that out before it happens rather than
        // letting the dependent quietly stall.
        const blocked = questline.dependents.filter((d) => !d.completedAt);
        const ok = await dialog.confirm({
          title: tr("quest.view.shelve.title"),
          description: blocked.length
            ? tr("quest.view.shelve.confirmWithDependents", {
                args: [
                  blocked
                    .map((d) => formatReference("quest", d.shortId))
                    .join(", "),
                ],
              })
            : tr("quest.view.shelve.confirm"),
          confirmLabel: tr("quest.view.shelve.confirmButton"),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) return;

        applyLifecycle(await questMutations.shelve(quest.id));

        // The board drops a shelved card from every column, so leaving the
        // drawer open would strand it over a card that is no longer there.
        // Only the `card` mount: the `dialog` mount previews a quest over an
        // epic page that deliberately lists shelved quests, and `Questline`
        // re-resolves the open node every render, so it simply restyles.
        if (context === "card") props.onClose?.();
      },
    },
    [
      questMutations,
      quest.id,
      questline,
      dialog,
      tr,
      context,
      props.onClose,
      props.onQuestChange,
    ],
  );

  const unshelveAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.unshelve(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  // A dialog of its own rather than `dialog.prompt` since #Q4408: besides
  // the reason it takes the day the hold lifts on its own. The reason is
  // still one sentence posted to the discussion, and `MentionNotifier`
  // matches `@name` out of it as it does out of any comment.
  const holdAction = useAction<
    [reason: string, until: string | undefined],
    void
  >(
    {
      handler: async (_ctx, reason, until) => {
        applyLifecycle(await questMutations.hold(quest.id, reason, until));
        setShowHoldDialog(false);
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  const unholdAction = useAction<[], void>(
    {
      handler: async () => {
        const ok = await dialog.confirm({
          title: tr("quest.view.unhold.title"),
          description: tr("quest.view.unhold.confirm"),
          confirmLabel: tr("quest.view.unhold.confirmButton"),
          cancelLabel: tr("common.cancel"),
        });
        if (!ok) return;

        applyLifecycle(await questMutations.unhold(quest.id));
      },
    },
    [questMutations, quest.id, dialog, tr, props.onQuestChange],
  );

  // Mark as ready and Mark as draft (#E178), a loose quest's own verbs. No
  // confirm on either: each is the other's undo, and neither touches work
  // in progress.
  const readyAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.ready(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  const draftAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.draft(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  // Accept on a loose draft asks first (#E178): the server refuses to accept
  // a draft, so the page marks it ready and then accepts it, and says so
  // before it does. A draft of an epic never gets here: its epic withholds
  // Accept (`questAcceptGate`).
  const acceptAction = useAction<[], void>(
    {
      handler: async () => {
        if (quest.metadata.status === "draft" && quest.epicId == null) {
          const ok = await dialog.confirm({
            title: tr("quest.view.acceptDraft.title"),
            description: tr("quest.view.acceptDraft.confirm", {
              args: [formatReference("quest", quest.shortId)],
            }),
            confirmLabel: tr("quest.view.acceptDraft.confirmButton"),
            cancelLabel: tr("common.cancel"),
          });
          if (!ok) return;
          applyLifecycle(await questMutations.ready(quest.id));
        }
        applyLifecycle(await questMutations.accept(quest.id));
      },
    },
    [
      questMutations,
      quest.id,
      quest.shortId,
      quest.epicId,
      quest.metadata.status,
      dialog,
      tr,
      props.onQuestChange,
    ],
  );

  // Assigned is not started (#E196): a todo quest assigned to somebody else
  // is theirs to start, and the server refuses Accept on it. The takeover is
  // assign it to yourself, then Start.
  const me = useAuth().user?.id;
  const assignedElsewhere =
    !!quest.acceptedBy && quest.acceptedBy !== me && !quest.acceptedAt;
  const assignedToMe = !!quest.acceptedBy && quest.acceptedBy === me;
  const members = useProjectUsers(assignedElsewhere);
  const holderName = assignedElsewhere
    ? String(
        displayName(
          members.find((member) => member.id === quest.acceptedBy),
          quest.acceptedBy,
        ),
      )
    : undefined;
  const takeOverAction = useAction<[], void>(
    {
      handler: async () => {
        if (!me) return;
        applyLifecycle(await questMutations.assign(quest.id, me));
      },
    },
    [questMutations, quest.id, me, props.onQuestChange],
  );

  const completeAction = useAction<
    [
      message: string | undefined,
      waive: Array<{ objectiveId: number; reason: string }>,
    ],
    void
  >(
    {
      handler: async (_ctx, message, waive) => {
        applyLifecycle(
          await questMutations.complete(quest.id, { message, waive }),
        );
        setShowCompleteDialog(false);
        // The page mount STAYS. Completing used to push back to the list,
        // which threw away the summary that was just written — the one
        // moment the reader most wants to see it rendered. The card mount
        // still closes: the board behind it is the thing being worked, and
        // its column has already been updated through `onQuestChange`.
        props.onClose?.();
      },
    },
    [questMutations, quest.id, props.onClose, props.onQuestChange],
  );
  const completing = completeAction.loading;

  // Mark landed (#Q5103): a landing quest completes without its pull
  // request merging, confirmed with that pull request named.
  const confirmLanded = useConfirmMarkLanded();
  const markLandedAction = useAction<[], void>(
    {
      handler: async () => {
        const confirmed = await confirmLanded(
          formatReference("quest", quest.shortId),
          quest.pullRequests ?? [],
        );
        if (!confirmed) return;
        applyLifecycle(await questMutations.markLanded(quest.id));
      },
    },
    [questMutations, quest, confirmLanded, props.onQuestChange],
  );

  const requestReviewAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.requestReview(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  const approveAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.approve(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  const requestChangesAction = useAction<[reason: string], void>(
    {
      handler: async (_ctx, reason) => {
        applyLifecycle(await questMutations.requestChanges(quest.id, reason));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  // Stop (#Q5187): In progress back to To do from the rail's Status
  // picker, the start cleared and the assignee kept (`keepAssignee`), as the
  // board's drag from In progress to To do does (#Q4872). No confirm: Start
  // undoes it.
  const stopAction = useAction<[], void>(
    {
      handler: async () => {
        applyLifecycle(await questMutations.stop(quest.id));
      },
    },
    [questMutations, quest.id, props.onQuestChange],
  );

  /**
   * The attachment row's write. A refused save is toasted by the root
   * listener, where it used to be an unhandled rejection.
   */
  const attachmentsAction = useAction<[attachments: string[]], void>(
    {
      handler: async (_ctx, attachments) => {
        applyLifecycle(
          await questApi.updateQuestById({
            params: { id: quest.id },
            body: { attachments },
          }),
        );
      },
    },
    [questApi, quest.id, props.onQuestChange],
  );

  // Page-wide (#E59 rule 10): every lifecycle control waits while any verb
  // runs, since `run()` drops a second call in silence.
  const busy =
    unassignAction.loading ||
    shelveAction.loading ||
    unshelveAction.loading ||
    holdAction.loading ||
    unholdAction.loading ||
    readyAction.loading ||
    draftAction.loading ||
    acceptAction.loading ||
    takeOverAction.loading ||
    stopAction.loading ||
    markLandedAction.loading ||
    completing;

  const unassignQuest = {
    disabled: busy || !questApi.unassignQuest.can(),
    onClick: () => void unassignAction.run(),
  };
  const shelveQuest = {
    disabled: busy || !questApi.shelveQuest.can(),
    onClick: () => void shelveAction.run(),
  };
  const unshelveQuest = {
    disabled: busy || !questApi.unshelveQuest.can(),
    onClick: () => void unshelveAction.run(),
  };
  const holdQuest = {
    disabled: busy || !questApi.holdQuest.can(),
    onClick: () => setShowHoldDialog(true),
  };
  const unholdQuest = {
    disabled: busy || !questApi.unholdQuest.can(),
    onClick: () => void unholdAction.run(),
  };

  // The rail's Status picker (#Q5187): the same verbs as the header and the
  // action rows, each with its own gate. The dialog mount withholds the
  // lifecycle verbs its header withholds (Start, Stop, Complete, Mark
  // landed), and keeps the ones its rail already offers.
  const lifecycle = context !== "dialog";
  const statusVerbs: QuestStatusMoves = {
    ready: {
      run: () => void readyAction.run(),
      disabled: !questMutations.can.ready,
    },
    draft: {
      run: () => void draftAction.run(),
      disabled: !questMutations.can.draft,
    },
    hold: { run: holdQuest.onClick, disabled: !questApi.holdQuest.can() },
    unhold: { run: unholdQuest.onClick, disabled: !questApi.unholdQuest.can() },
    shelve: { run: shelveQuest.onClick, disabled: !questApi.shelveQuest.can() },
    unshelve: {
      run: unshelveQuest.onClick,
      disabled: !questApi.unshelveQuest.can(),
    },
    ...(lifecycle
      ? {
          // Somebody else's quest is theirs to start (#E196): the header
          // offers the takeover, the picker says whose it is.
          accept: {
            run: () => void acceptAction.run(),
            disabled:
              !questApi.acceptQuest.can() ||
              acceptWithheld !== undefined ||
              assignedElsewhere,
            title: assignedElsewhere
              ? tr("quest.view.assignedTo", { args: [holderName ?? ""] })
              : acceptWithheld,
          },
          stop: {
            run: () => void stopAction.run(),
            disabled: !questMutations.can.unassign,
          },
          requestReview: {
            run: () => void requestReviewAction.run(),
            disabled: !questMutations.can.requestReview,
          },
          approve: {
            run: () => void approveAction.run(),
            disabled: !questMutations.can.approve,
          },
          requestChanges: {
            run: () => {
              const reason = window.prompt(tr("quest.review.requestChanges"));
              if (reason?.trim()) void requestChangesAction.run(reason.trim());
            },
            disabled: !questMutations.can.requestChanges,
          },
          complete: {
            run: () => setShowCompleteDialog(true),
            disabled: !questApi.completeQuest.can(),
          },
          markLanded: {
            run: () => void markLandedAction.run(),
            disabled: !questMutations.can.markLanded,
          },
        }
      : {}),
  };

  // Hoisted so the two mounts can place the same rail differently: the page
  // stands it up as a full-height column beside the scrolling body, the card
  // stacks it underneath.
  const railNode = (
    <QuestViewRail
      quest={quest}
      onUpdate={(it) => {
        updateQuest(it);
        alepha.store.set(currentQuestAtom, it);
      }}
      onShelve={shelveQuest.onClick}
      onUnshelve={unshelveQuest.onClick}
      onHold={holdQuest.onClick}
      onUnhold={unholdQuest.onClick}
      onUnassign={unassignQuest.onClick}
      onReady={() => void readyAction.run()}
      onDraft={() => void draftAction.run()}
      readyDisabled={busy || !questMutations.can.ready}
      draftDisabled={busy || !questMutations.can.draft}
      shelveDisabled={shelveQuest.disabled}
      unshelveDisabled={unshelveQuest.disabled}
      holdDisabled={holdQuest.disabled}
      unholdDisabled={unholdQuest.disabled}
      unassignDisabled={unassignQuest.disabled}
      statusVerbs={statusVerbs}
      statusBusy={busy}
      showEdit={showDialog}
      setShowEdit={setShowDialog}
    />
  );

  return (
    // The quest sits directly on the page surface: no card, no border, no
    // radius, no margin.
    //
    // Transparent on the page so the shell's dot texture shows through. It
    // used to paint `bg-background` here to match the content panel, which
    // was seamless while that panel was flat and became an opaque patch the
    // moment it gained the dots.
    //
    // The card mount still paints it: there it covers the Sheet's
    // `bg-popover`, which is what keeps the drawer and the route looking
    // like one view rather than two surfaces.
    <div
      key={quest.id}
      className={
        context === "card"
          ? // One column that scrolls as a whole, because the sheet is half
            // a viewport wide and has no room to stand anything beside
            // anything else.
            "bg-background flex flex-1 flex-col overflow-hidden"
          : // Page AND dialog. Below `lg` this scrolls as one column, so the
            // rail is reached by scrolling past the body. From `lg` it stops
            // scrolling and becomes the row that stands the rail up beside
            // the body, each with its own overflow. That is also what pins
            // the header, since the sticky header then lives in the LEFT
            // column's scrollport rather than in one that holds the rail too.
            //
            // A viewport breakpoint is honest for the dialog: its width is
            // `min(1400px, 100vw-4rem)`, so it tracks the window until it
            // caps. The card is the only mount where the two disagree, and
            // the card is not in this branch.
            "bg-background flex flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden"
      }
    >
      {/* The scroll surface at `lg`: the LEFT column only, which is what
          makes the rail beside it stand still while this scrolls. Below
          `lg`, on the page and in the dialog, it owns no scroll at all and
          the root above does the work.

          ⚠️ `overflow-x-clip` below `lg`, never `overflow-x-hidden`: CSS
          turns a `hidden` x into an `auto` y, so the column became a
          scroller of its own, and on a 411x845 phone it scrolled the body
          inside 456px while the rail stood still under it, a third of the
          screen (#Q4418). `clip` crops wide content the same way without
          making a scroll container.

          The card is the exception on purpose: its root does not scroll,
          so this column is its scroll surface at every width. */}
      <div
        className={`flex min-w-0 flex-1 flex-col ${
          context === "card"
            ? "overflow-x-hidden overflow-y-auto"
            : "overflow-x-clip lg:overflow-x-hidden lg:overflow-y-auto"
        }`}
      >
        {/* `px-4` below `lg`: `px-10` cost a phone 80px of a 411px width,
            and every line of the title it took back. */}
        <div className="flex flex-1 flex-col gap-6 px-4 pt-4 pb-14 lg:px-10">
          {/* Chips: what this quest IS right now, above the title that says
              what it is about. Deliberately outside the sticky header below,
              so the one line worth pinning while the body scrolls stays one
              line. `-mx-5 -mt-4` moves here because this is the flush top
              edge now, and `-mb-7` cancels the container's `gap-6` and the
              header's extra top padding: the
              chips label the title directly below them and a 24px trench
              between the two read as two unrelated rows. */}
          {/* `pr-14` in the dialog, dropped at `lg`: below `lg` the rail
              is stacked at the bottom, so this row is what sits under the
              popup's floating close and its "updated ..." stamp would run
              beneath the X. From `lg` the rail is the top-right corner
              instead and reserves the space itself. */}
          {/* `relative z-20`: `-mb-7` slides the sticky header 4px over
              this row, and the header is opaque at `z-10`, so it cut the
              bottom edge off the status badge, the tallest thing here. The
              row paints above the header's empty top padding instead. */}
          <div
            className={`relative z-20 -mx-4 -mt-4 -mb-7 flex flex-wrap items-center gap-2 px-4 pt-4 lg:-mx-10 lg:px-10 ${
              context === "dialog" ? "pr-14 lg:pr-10" : ""
            }`}
          >
            {/* The reference leads the row rather than the title: it is
                for citing and copying, and on the title line it pushed the
                words people read into the cut. */}
            <span
              data-testid="quest-reference"
              className="text-muted-foreground font-mono text-xs"
            >
              {formatReference("quest", quest.shortId)}
            </span>
            <Badge variant="tint" tone={statusTone}>
              <StatusIcon className="size-3" aria-hidden="true" />
              {statusLabel}
            </Badge>

            {/* A dated hold (#Q4408) says when it lifts, beside On hold. */}
            {quest.heldAt && quest.heldUntil && (
              <Badge
                variant="tint"
                tone={statusTone}
                data-testid="quest-held-until"
              >
                <CalendarClock className="size-3" />
                {tr("quest.view.heldUntil", {
                  args: [l(quest.heldUntil, { date: "ll" })],
                })}
              </Badge>
            )}

            {quest.feedbackId != null && (
              <QuestViewFeedbackBadge feedbackId={quest.feedbackId} />
            )}

            {dueChip}

            {/* Right-aligned, and last in the DOM: it is the least important
                thing in the row and should be the last thing a screen reader
                reaches. */}
            <span className="text-muted-foreground ml-auto text-xs">
              {tr("quest.view.updated", {
                args: [String(dt.of(quest.updatedAt).fromNow())],
              })}
            </span>
          </div>

          {/* Sticky header — stays visible as the quest body scrolls, from
              `lg` on the page and in the dialog and at every width in the
              card; below `lg` the page and the dialog let it scroll away
              (#Q4418, the className below says why).
              `-mx-5` spans the full width; the top offset now belongs to the
              chips row above, which is what sits flush with the top edge.
              Carries the title (prefixed with #shortId), the priority badge
              and the edit/duplicate/timer affordances. */}
          <header
            // Named so a spec can ask what this row carries. It is what
            // #P2117 was about: the row must hold the title and the actions
            // and nothing the chips above it already said.
            data-testid="quest-header"
            // `items-start`: the title wraps now, and the actions line up with
            // its first line rather than floating in the middle of three.
            // `py-2.5`, the same above and below: pinned, the row stands
            // alone under the top edge, and `pt-1.5 pb-3` left it sitting
            // high. The chips row's `-mb-7` takes the extra 4px back, so the
            // unscrolled spacing under the chips is unchanged.
            //
            // Pinned from `lg` only on the page and in the dialog (#Q4418):
            // below it the title wraps over four or five lines on a phone,
            // and a pinned row that tall left the body a strip. It scrolls
            // away there with the chips above it. The card keeps it pinned
            // at every width, since its back arrow is the drawer's only way
            // out.
            className={`bg-background border-border top-0 z-10 -mx-4 flex items-start gap-3 border-b px-4 py-2.5 lg:-mx-10 lg:px-10 ${
              context === "card" ? "sticky" : "lg:sticky"
            }`}
          >
            {/* Card mount only. On the page the breadcrumb already walks up
                and the arrow was redundant beside it, but in the kanban
                drawer this IS the close affordance: the sheet has no other
                visible way out, so dropping it there would strand the
                reader. */}
            {context === "card" && (
              <Button
                type="button"
                variant="minimal"
                size="sm"
                className="h-7 w-7 shrink-0 p-0"
                aria-label={tr("quest.view.back")}
                onClick={handleBack}
              >
                <ArrowLeft className="size-4" />
              </Button>
            )}

            {/* Title column. Tags used to stack under the title here and are
                now the rail's alone: rendering them in both places put the
                same chips on screen twice on the page mount, where the rail
                is always visible. */}
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              {/* Inter, not Cinzel: the RPG surface is vocabulary, not
                  lettering. The page mount is 28px/600; the card back and the
                  dialog stay at 18px, where 28px would eat a half-width
                  sheet.

                  In the dialog the title is a real anchor to the quest's own
                  page. It is the one mount where "the same thing, elsewhere"
                  exists and is worth offering, and an anchor rather than a
                  handler so cmd-click opens it in a tab and hovering shows
                  where it goes. `router.path` inherits `projectSlug` from the
                  route the dialog is open over, which is always inside the
                  project. */}
              {context === "dialog" ? (
                <Link
                  href={router.path("projectQuest", {
                    params: {
                      projectSlug: router.state.params.projectSlug,
                      shortId: String(quest.shortId),
                    },
                  })}
                  className="line-clamp-2 text-lg leading-snug font-bold break-words"
                  title={titleText}
                >
                  {titleContent}
                </Link>
              ) : (
                <span
                  // Wraps rather than truncating: a long title was cut with
                  // its end readable only in the browser's tab title.
                  className={`leading-tight font-semibold text-balance break-words ${
                    context === "page"
                      ? "text-2xl tracking-[-0.4px]"
                      : "text-lg font-bold"
                  }`}
                  title={titleText}
                >
                  {titleContent}
                </span>
              )}
            </div>

            {/* ⚠️ No Shelved badge here, deliberately. It used to sit
                between the title and Edit and said the same word the status
                chip above the title already says, in every mount - the chips
                row is outside every `context` branch - so a shelved quest
                announced itself twice on one screen (feedback #P2117).

                Same decision as the tags three lines above: the chips row is
                where what this quest IS belongs, and the header is the one
                line worth pinning while the body scrolls.

                ⚠️ The same holds for HELD, which is why there is no badge
                for it here either. `on_hold` is a derived status like the
                other four, so `statusLabel` / `statusTone` above already
                render it as an "On hold" chip in the destructive tone. The
                one thing the header does carry for a hold is the WAY OUT:
                the lifecycle slot below offers Lift hold in place of an
                Accept or Complete the server would refuse. */}
            {/* The lifecycle primary (Edit moved to the rail's action list,
                #Q5173). The sticky bottom action
                bar this replaces held Accept / Complete opposite Shelve and
                Abandon; the mockup has no bar, so the two lifecycle verbs
                come up here — where the reader already is — and the rest
                moves into the rail. The primary slot is state-dependent:
                Accept on a `todo` quest, Complete on an accepted one, nothing
                once it is done. */}
            {!quest.completedAt && project && (
              <div className="flex shrink-0 items-center gap-1">
                {/* ⚠️ Page context only, and for the same reason the
                    lifecycle verb is: the dialog withholds a decision that
                    wants the quest in front of you, and handing it to an
                    agent is that kind of decision.

                    The completed half of the gate is met by placement, this
                    whole block being inside `!quest.completedAt`; only the
                    epic phase has to be asserted, and `withheldReason` is
                    the shared helper's answer. The menu renders nothing on
                    an empty list, so a withheld quest shows no button. */}
                {context === "page" && (
                  <QuestViewUntrusted
                    quest={quest}
                    onChanged={(patch) => {
                      const next = { ...quest, ...patch };
                      updateQuest(next);
                      alepha.store.set(currentQuestAtom, next);
                    }}
                  />
                )}
                {context === "page" && (
                  // The prompts pinned on the Quest view (#Q4284), the quest
                  // filled in, each shown when its arg accepts the quest's
                  // status.
                  <PinnedPromptsButton
                    page="quest"
                    item={questPromptItem(quest)}
                  />
                )}
                {/* Edit, in the rail, is on every mount; the lifecycle verb
                    is not.
                    Accept and Complete share one slot, so the dialog drops
                    the slot rather than showing Complete and hiding Accept,
                    which would have read as "this quest cannot be taken"
                    rather than "not from here". Both verbs are one click
                    away through the title. */}
                {context === "dialog" ? null : quest.heldAt ? (
                  // ⚠️ Not "Accept, disabled". Both Accept and Complete are
                  // refused server-side while a quest is held, and a greyed
                  // primary with a tooltip would say the quest is stuck
                  // without offering the one click that unsticks it. The
                  // slot is state-dependent already; held is a state.
                  <Button
                    type="button"
                    variant="outlined"
                    disabled={unholdQuest.disabled}
                    loading={unholdAction.loading}
                    onClick={unholdQuest.onClick}
                  >
                    <PlayCircle className="size-4" />
                    <span className="hidden sm:inline">
                      {tr("quest.view.actions.unhold")}
                    </span>
                  </Button>
                ) : quest.acceptedAt ? (
                  <Button
                    type="button"
                    className="bg-green-600 text-white hover:bg-green-700"
                    // No longer gated on every box being ticked: the
                    // dialog now asks for a reason per unticked objective
                    // and waives it. The old gate's only escape was to tick
                    // a box for work nobody did.
                    disabled={busy || !questApi.completeQuest.can()}
                    onClick={() => setShowCompleteDialog(true)}
                  >
                    <CircleCheck className="size-4" />
                    <span className="hidden sm:inline">
                      {tr("quest.view.actions.complete")}
                    </span>
                  </Button>
                ) : assignedElsewhere ? (
                  // Not Accept, which the server refuses on another's
                  // quest: the takeover, which leaves it todo and yours to
                  // Start (#E196). The title names who holds it now.
                  <Button
                    type="button"
                    variant="outlined"
                    data-testid="quest-assign-to-me"
                    disabled={busy || !questApi.assignQuest.can() || !me}
                    loading={takeOverAction.loading}
                    title={tr("quest.view.assignedTo", {
                      args: [holderName ?? ""],
                    })}
                    onClick={() => void takeOverAction.run()}
                  >
                    <UserPlus className="size-4" />
                    <span className="hidden sm:inline">
                      {tr("quest.view.actions.assignToMe")}
                    </span>
                  </Button>
                ) : (
                  // The default Button, so the page's main action is the
                  // theme's primary. It was a fixed blue-600 under a border
                  // the Button mixes from `--primary`: a blue button with a
                  // green edge in Forest, an orange one in Tangor (#Q4500).
                  <Button
                    type="button"
                    disabled={
                      busy ||
                      !questApi.acceptQuest.can() ||
                      acceptWithheld !== undefined
                    }
                    loading={acceptAction.loading}
                    title={acceptWithheld}
                    onClick={() => void acceptAction.run()}
                  >
                    <Signature className="size-4" />
                    <span className="hidden sm:inline">
                      {/* Yours already: the verb is to start it (#E196). */}
                      {assignedToMe
                        ? tr("quest.view.actions.start")
                        : tr("quest.view.actions.accept")}
                    </span>
                  </Button>
                )}
              </div>
            )}
            {quest.metadata.status === "review" &&
              context !== "dialog" &&
              (questMutations.can.approve ||
                questMutations.can.requestChanges) && (
                <div className="flex shrink-0 items-center gap-1">
                  {questMutations.can.approve && (
                    <Button
                      type="button"
                      data-testid="quest-approve"
                      loading={approveAction.loading}
                      onClick={() => void approveAction.run()}
                    >
                      <CircleCheck className="size-4" />
                      <span className="hidden sm:inline">
                        {tr("quest.review.approve")}
                      </span>
                    </Button>
                  )}
                  {questMutations.can.requestChanges && (
                    <Button
                      type="button"
                      variant="outlined"
                      data-testid="quest-request-changes"
                      loading={requestChangesAction.loading}
                      onClick={() => {
                        const reason = window.prompt(
                          tr("quest.review.requestChanges"),
                        );
                        if (reason?.trim()) {
                          void requestChangesAction.run(reason.trim());
                        }
                      }}
                    >
                      <span className="hidden sm:inline">
                        {tr("quest.review.requestChanges")}
                      </span>
                    </Button>
                  )}
                </div>
              )}
            {quest.metadata.status === "landing" &&
              context !== "dialog" &&
              questMutations.can.markLanded && (
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="outlined"
                    data-testid="quest-mark-landed"
                    loading={markLandedAction.loading}
                    onClick={() => void markLandedAction.run()}
                  >
                    <GitPullRequestArrow className="size-4" />
                    <span className="hidden sm:inline">
                      {tr("landing.markLanded.action")}
                    </span>
                  </Button>
                </div>
              )}
          </header>

          {/* Body, and below it the rail on the one mount that keeps the
              rail inside this scroll flow. Page and dialog both put theirs
              outside as a standing sibling instead, so for them this column
              holds the body alone. */}
          <div className="flex flex-col gap-6">
            <div
              // What the phone spec (#Q4418) measures: the share of the
              // screen the body gets once it is scrolled into.
              data-testid="quest-body"
              className="flex min-w-0 flex-1 flex-col gap-6"
            >
              <QuestViewQuestline quest={quest} questline={questline} />

              {/* Description (collapsible, default expanded) */}
              <CollapsibleBlock
                icon={<FileText className="size-5" />}
                label={tr("quest.view.description")}
                defaultOpen
              >
                <QuestDescription
                  quest={quest}
                  onEdit={() => setShowDialog(true)}
                />
              </CollapsibleBlock>

              {/* Objectives (collapsible, default expanded) */}
              {quest.objectives.length > 0 && (
                <CollapsibleBlock
                  icon={<ListChecks className="size-5" />}
                  label={tr("quest.view.objectives")}
                  // Open while there is work to do, folded once there is
                  // not: on a finished quest the checklist is all ticks, and
                  // the progress in the header already says so. The reader
                  // came for what happened, which is the Discussion below.
                  defaultOpen={!quest.completedAt}
                  aside={
                    <div className="flex shrink-0 items-center gap-2">
                      <span className="text-muted-foreground text-xs">
                        {tr("quest.view.objectivesProgress", {
                          args: [
                            String(quest.metadata.objectivesProgress.completed),
                            String(quest.metadata.objectivesProgress.total),
                          ],
                        })}
                      </span>
                      {/* Decorative: the count beside it already carries the
                          meaning, so the bar is aria-hidden rather than a
                          progressbar a screen reader has to read twice. */}
                      <div
                        aria-hidden="true"
                        className="bg-muted h-1 w-24 overflow-hidden rounded-full"
                      >
                        <div
                          className="bg-foreground/70 h-full rounded-full"
                          style={{
                            width: `${
                              quest.metadata.objectivesProgress.total > 0
                                ? Math.round(
                                    (quest.metadata.objectivesProgress
                                      .completed /
                                      quest.metadata.objectivesProgress.total) *
                                      100,
                                  )
                                : 0
                            }%`,
                          }}
                        />
                      </div>
                    </div>
                  }
                >
                  <QuestViewObjectives
                    quest={quest}
                    onQuestUpdate={(updatedQuest) => {
                      updateQuest(updatedQuest);
                      alepha.store.set(currentQuestAtom, updatedQuest);
                    }}
                  />
                </CollapsibleBlock>
              )}

              {/* Attachments. Non-collapsible, and rendered even when empty
                  on an open quest: the section used to be hidden until a
                  file existed, which left no way to add the first one
                  without going through the edit dialog. `QuestAttachments`
                  is the upload control that already existed for that dialog
                  and had no caller at all. */}
              {(quest.attachments?.length || !quest.completedAt) && (
                <CollapsibleBlock
                  icon={<Paperclip className="size-5" />}
                  label={tr("quest.view.attachments")}
                  defaultOpen
                  // The count, so a folded section still says whether there
                  // is anything in it. Without it a collapsed Attachments
                  // and an empty one look identical.
                  aside={
                    quest.attachments?.length ? (
                      <span className="text-muted-foreground shrink-0 text-xs">
                        {quest.attachments.length}
                      </span>
                    ) : undefined
                  }
                >
                  <QuestAttachments
                    questId={quest.id}
                    value={quest.attachments ?? []}
                    disabled={
                      !!quest.completedAt || !questApi.updateQuestById.can()
                    }
                    onChange={(attachments) =>
                      void attachmentsAction.run(attachments)
                    }
                  />
                </CollapsibleBlock>
              )}

              {/* Discussion: the quest's history events and its comments in
                  one feed. Collapsible like its siblings, open by default. */}
              <QuestDiscussion
                quest={quest}
                onDraftChange={setDrafting}
                // The answer removed the tag server-side: read the quest
                // again, so the tag leaves the rail and its removal joins
                // the feed.
                onAnswered={() => void answeredAction.run()}
              />
            </div>

            {/* The card mount stacks the rail under the body: a drawer is a
                single narrow column, and a 308px rail beside a ~360px body
                would leave neither readable. Page and dialog put it outside
                this scroll container entirely, below. */}
            {context === "card" && (
              <aside className="border-border w-full border-t pt-4">
                {railNode}
              </aside>
            )}
          </div>
        </div>
      </div>

      {/* A full-height bar, not a card, and a SIBLING of the scroll surface
          rather than a child of it. That is what makes it stand still while
          the body scrolls, and what lets it start at the very top of the page
          instead of below the title.

          It carries its own `overflow-y-auto` because a long rail must still
          be reachable on a short viewport; it just does not move when the
          quest does. Below `lg` it is a full-width section under the body,
          in the root's one scroll, reached by scrolling past the body: the
          viewport cannot afford 308px of chrome beside the prose. */}
      {/* `lg:pt-12` in the dialog only. From `lg` this panel IS the popup's
          top-right corner, and the close floats there over whatever the rail
          scrolls beneath it; without the reserve, Status and its value opened
          underneath the X. The page has no floating close, so it keeps the
          even `p-4`. */}
      {context !== "card" && (
        <aside
          data-testid="quest-rail"
          className={`border-border bg-muted/20 w-full shrink-0 border-t p-4 lg:w-[308px] lg:overflow-y-auto lg:border-t-0 lg:border-l ${
            context === "dialog" ? "lg:pt-12" : ""
          }`}
        >
          {railNode}
        </aside>
      )}
      <QuestHoldDialog
        open={showHoldDialog}
        onOpenChange={(open) => {
          if (!holdAction.loading) setShowHoldDialog(open);
        }}
        submitting={holdAction.loading}
        onConfirm={(reason, until) => void holdAction.run(reason, until)}
      />
      <QuestCompletionDialog
        open={showCompleteDialog}
        onOpenChange={(open) => {
          if (!completing) setShowCompleteDialog(open);
        }}
        submitting={completing}
        unticked={quest.objectives.filter((o) => !o.completed)}
        onConfirm={(message, waive) => void completeAction.run(message, waive)}
      />
    </div>
  );
};

/**
 * Which mount `QuestView` is rendering as.
 *
 * One component, two mounts: `WorkRouter`'s `projectQuest` lazy-loads this
 * exact file, and the kanban board mounts it inside a `Sheet`. Every change
 * here therefore pays twice, which is why this is a prop over a fork.
 */
export type QuestViewContext = "page" | "card" | "dialog";

/**
 * The questline before it has answered: no predecessor, no dependents.
 */
const NO_QUESTLINE: {
  predecessor?: {
    id: number;
    shortId: number;
    title: string;
    completedAt?: string;
    shelvedAt?: string;
    draftAt?: string;
  };
  dependents: Array<{
    id: number;
    shortId: number;
    title: string;
    completedAt?: string;
    shelvedAt?: string;
    draftAt?: string;
  }>;
} = { dependents: [] };

export default QuestView;
