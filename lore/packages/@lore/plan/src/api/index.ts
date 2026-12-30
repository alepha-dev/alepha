import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";

import { AdminModelPriceController } from "./controllers/AdminModelPriceController.ts";
import { AreaController } from "./controllers/AreaController.ts";
import { EpicController } from "./controllers/EpicController.ts";
import { EpicReviewController } from "./controllers/EpicReviewController.ts";
import { FeedbackCommentController } from "./controllers/FeedbackCommentController.ts";
import { FeedbackController } from "./controllers/FeedbackController.ts";
import { KanbanController } from "./controllers/KanbanController.ts";
import { ProjectReportsController } from "./controllers/ProjectReportsController.ts";
import { QuestAgentController } from "./controllers/QuestAgentController.ts";
import { QuestAttachmentController } from "./controllers/QuestAttachmentController.ts";
import { QuestAuthorshipController } from "./controllers/QuestAuthorshipController.ts";
import { QuestCommentController } from "./controllers/QuestCommentController.ts";
import { QuestController } from "./controllers/QuestController.ts";
import { QuestUsageController } from "./controllers/QuestUsageController.ts";
import { ReleaseController } from "./controllers/ReleaseController.ts";
import { QuestMemberRemoval } from "./hooks/QuestMemberRemoval.ts";
import { EpicJobs } from "./jobs/EpicJobs.ts";
import { QuestReminderNotifications } from "./notifications/QuestReminderNotifications.ts";
import { EpicResourceKind } from "./resources/EpicResourceKind.ts";
import { FeedbackResourceKind } from "./resources/FeedbackResourceKind.ts";
import { QuestResourceKind } from "./resources/QuestResourceKind.ts";
import { ReleaseResourceKind } from "./resources/ReleaseResourceKind.ts";
import { ActiveQuestsMetric } from "./services/ActiveQuestsMetric.ts";
import { AreaService } from "./services/AreaService.ts";
import { BoardColumnsMetric } from "./services/BoardColumnsMetric.ts";
import { BurnupMetric } from "./services/BurnupMetric.ts";
import { CompletedPerWeekMetric } from "./services/CompletedPerWeekMetric.ts";
import { CompletedThisWeekMetric } from "./services/CompletedThisWeekMetric.ts";
import { CostByAgentMetric } from "./services/CostByAgentMetric.ts";
import { CostPerQuestMetric } from "./services/CostPerQuestMetric.ts";
import { CycleTimeMetric } from "./services/CycleTimeMetric.ts";
import { DashboardFlowSeries } from "./services/DashboardFlowSeries.ts";
import { DraftEpicsMetric } from "./services/DraftEpicsMetric.ts";
import { DueSoonMetric } from "./services/DueSoonMetric.ts";
import { EpicAgentService } from "./services/EpicAgentService.ts";
import { EpicCsvFormatter } from "./services/EpicCsvFormatter.ts";
import { EpicDependencyService } from "./services/EpicDependencyService.ts";
import { EpicProgressMetric } from "./services/EpicProgressMetric.ts";
import { EpicProgressService } from "./services/EpicProgressService.ts";
import { EpicReviewService } from "./services/EpicReviewService.ts";
import { EpicsInFlightMetric } from "./services/EpicsInFlightMetric.ts";
import { EpicWorkflowService } from "./services/EpicWorkflowService.ts";
import { FeedbackAgentService } from "./services/FeedbackAgentService.ts";
import { FeedbackPageName } from "./services/FeedbackPageName.ts";
import { FeedbackRateLimiter } from "./services/FeedbackRateLimiter.ts";
import { FeedbackTriageService } from "./services/FeedbackTriageService.ts";
import { FeedbackTrustedReporters } from "./services/FeedbackTrustedReporters.ts";
import { HeldQuestsMetric } from "./services/HeldQuestsMetric.ts";
import { ModelPriceService } from "./services/ModelPriceService.ts";
import { OpenQuestScope } from "./services/OpenQuestScope.ts";
import { PlanAudits } from "./services/PlanAudits.ts";
import { PlanCodeContext } from "./services/PlanCodeContext.ts";
import { PlanCommentSubjects } from "./services/PlanCommentSubjects.ts";
import { PlanCommitReferences } from "./services/PlanCommitReferences.ts";
import { PlanExportSources } from "./services/PlanExportSources.ts";
import { PlanGitHubTrail } from "./services/PlanGitHubTrail.ts";
import { PlanGitPushGuard } from "./services/PlanGitPushGuard.ts";
import { PlanLiveQuestCommits } from "./services/PlanLiveQuestCommits.ts";
import { PlanLiveQuests } from "./services/PlanLiveQuests.ts";
import { PlanOutsideText } from "./services/PlanOutsideText.ts";
import { PlanPrompts } from "./services/PlanPrompts.ts";
import { PlanQuestTags } from "./services/PlanQuestTags.ts";
import { ProjectFeedbackReportService } from "./services/ProjectFeedbackReportService.ts";
import { ProjectFlowReportService } from "./services/ProjectFlowReportService.ts";
import { ProjectReleasesReportService } from "./services/ProjectReleasesReportService.ts";
import { ProjectReportsService } from "./services/ProjectReportsService.ts";
import { QuestAgentService } from "./services/QuestAgentService.ts";
import { QuestAttachmentService } from "./services/QuestAttachmentService.ts";
import { QuestBreakdownMetric } from "./services/QuestBreakdownMetric.ts";
import { QuestCommentService } from "./services/QuestCommentService.ts";
import { QuestCsvFormatter } from "./services/QuestCsvFormatter.ts";
import { QuestEditAccess } from "./services/QuestEditAccess.ts";
import { QuestEventSources } from "./services/QuestEventSources.ts";
import { QuestFlowHistory } from "./services/QuestFlowHistory.ts";
import { QuestFlowService } from "./services/QuestFlowService.ts";
import { QuestHistoryEntries } from "./services/QuestHistoryEntries.ts";
import { QuestHoldLifts } from "./services/QuestHoldLifts.ts";
import { QuestHoldTime } from "./services/QuestHoldTime.ts";
import { QuestJobSteps } from "./services/QuestJobSteps.ts";
import { QuestJobUsage } from "./services/QuestJobUsage.ts";
import { QuestLandingService } from "./services/QuestLandingService.ts";
import { QuestLifecycleService } from "./services/QuestLifecycleService.ts";
import { QuestProjectDeletion } from "./services/QuestProjectDeletion.ts";
import { QuestQueryService } from "./services/QuestQueryService.ts";
import { QuestReminders } from "./services/QuestReminders.ts";
import { QuestService } from "./services/QuestService.ts";
import { QuestStatusEvents } from "./services/QuestStatusEvents.ts";
import { QuestTagTallyService } from "./services/QuestTagTallyService.ts";
import { QuestUpdateService } from "./services/QuestUpdateService.ts";
import { QuestUsageService } from "./services/QuestUsageService.ts";
import { RecentlyShippedMetric } from "./services/RecentlyShippedMetric.ts";
import { ReleaseAttachmentService } from "./services/ReleaseAttachmentService.ts";
import { ReleaseContentService } from "./services/ReleaseContentService.ts";
import { ReleaseDependencyService } from "./services/ReleaseDependencyService.ts";
import { ReleaseDraftService } from "./services/ReleaseDraftService.ts";
import { ReleaseGateService } from "./services/ReleaseGateService.ts";
import { ReleaseOutlookMetric } from "./services/ReleaseOutlookMetric.ts";
import { ReleaseProgressMetric } from "./services/ReleaseProgressMetric.ts";
import { ReleasePublishGuards } from "./services/ReleasePublishGuards.ts";
import { ReleasesToPublishMetric } from "./services/ReleasesToPublishMetric.ts";
import { RemindersDueMetric } from "./services/RemindersDueMetric.ts";
import { ReportQuestReads } from "./services/ReportQuestReads.ts";
import { TagCompletionMetric } from "./services/TagCompletionMetric.ts";
import { UnfinishedJobQuests } from "./services/UnfinishedJobQuests.ts";
import { UntriagedFeedbackMetric } from "./services/UntriagedFeedbackMetric.ts";
import { WorkAssignedWork } from "./services/WorkAssignedWork.ts";
import { WorkAttentionSources } from "./services/WorkAttentionSources.ts";
import { WorkBuckets } from "./services/WorkBuckets.ts";
import { WorkDashboard } from "./services/WorkDashboard.ts";
import { WorkDashboardMetrics } from "./services/WorkDashboardMetrics.ts";
import { WorkErrorForwards } from "./services/WorkErrorForwards.ts";
import { WorkFileAccess } from "./services/WorkFileAccess.ts";
import { WorkFlowDashboardMetrics } from "./services/WorkFlowDashboardMetrics.ts";
import { WorkPlanDashboardMetrics } from "./services/WorkPlanDashboardMetrics.ts";
import { WorkProjectCounts } from "./services/WorkProjectCounts.ts";
import { WorkProjectEvents } from "./services/WorkProjectEvents.ts";
import { WorkProjectMerge } from "./services/WorkProjectMerge.ts";
import { WorkReportsOverview } from "./services/WorkReportsOverview.ts";
import { WorkYourDashboardMetrics } from "./services/WorkYourDashboardMetrics.ts";
import { YourQuestsMetric } from "./services/YourQuestsMetric.ts";

/**
 * The server half of `@lore/plan`, Lore as Jira: quests, epics, releases, areas, the kanban and feedback.
 *
 * It depends on `@lore/core` only: a feature that spans two modules goes through a core registry or a core link, never through an import of another feature module (`check:conventions`).
 *
 * Registered by `apps/lore/src/main.server.ts`, after every entry-level
 * substitution.
 *
 * @module
 */
export const LorePlanApi = $module({
  name: "lore.plan.api",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreApi],
  services: [
    // Feedback triaged by an agent job on the Agent host (#Q3988).
    FeedbackAgentService,
    // The project's trusted reporters (#Q4725), listed so their table is
    // declared at boot: the controller writing it is created on first use.
    FeedbackTrustedReporters,
    // The built-in prompts and their epic, quest and feedback args (#E174).
    PlanPrompts,
    // Pull requests and commits naming a quest attach themselves, from
    // GitHub's deliveries (#Q4367); nothing injects it.
    PlanGitHubTrail,
    // Registers the Quest Flow branch discoverer from start (#Q5099, #E246).
    QuestLandingService,
    // Registers Plan's subjects on core's `comments` (#E185); nothing
    // injects it.
    PlanCommentSubjects,
    // Quests and epics in a project export (#E198).
    PlanExportSources,
    // What a job key may not read: outside text nobody trusted (#Q4287).
    PlanOutsideText,
    // Quests worked by an agent job that pushes lore/q<n> (#Q3989).
    QuestAgentService,
    QuestAgentController,
    // Epics reviewed by an agent job, its key pinned to the epic (#Q4214):
    // listed so the key's quest-in-epic lookup is registered at boot.
    EpicAgentService,
    // Run a prompt on an Agent host from the CLI or MCP (#Q4225).
    // Every bucket of the package, at boot: an upload looks its bucket up
    // by name, and the controllers that use one stay pure (#Q3404).
    WorkBuckets,
    PlanAudits,
    // Plan's project events, in the core catalog (#Q3889); listed because
    // nothing injects them.
    WorkProjectEvents,
    QuestEditAccess,
    // The dashboard metrics' declarative half, which the resolvers and the
    // scope proof read on the server (the browser gets it from
    // `LorePlanWeb`).
    WorkDashboardMetrics,
    WorkFlowDashboardMetrics,
    WorkPlanDashboardMetrics,
    WorkYourDashboardMetrics,
    ReleaseAttachmentService,
    ReleaseDependencyService,
    ReleaseDraftService,
    ReleaseGateService,
    ReleasePublishGuards,
    ReleaseContentService,
    EpicDependencyService,
    // The epic rollup, on a service rather than on the controller now that
    // five surfaces read it: the Epics list, `epic_list`, `project_context`,
    // MCP output and the dashboard's epic card.
    EpicProgressService,
    // The one place the epic workflow's refusals are written (epic #31):
    // which quest action is allowed in which epic phase, and the words a
    // refusal carries. Injected by the quest and epic controllers.
    EpicWorkflowService,
    EpicReviewService,
    // The resource kinds each module registers on the core
    // `ResourceRegistry` (#E75, #Q2610), and Deploy's subscription to a
    // quest's deletion. Listed, because nothing injects them: a kind exists
    // only once its class is constructed.
    QuestResourceKind,
    EpicResourceKind,
    ReleaseResourceKind,
    FeedbackResourceKind,
    // Per-project counts each module registers on the core
    // `ProjectCountRegistry` (#Q2623); listed because nothing injects them.
    WorkProjectCounts,
    WorkAssignedWork,
    // Each module's part of the dashboard: scopes, default cards, and the
    // metric resolvers, which register themselves (#Q2623).
    WorkDashboard,
    // Who may read each module's attachment bucket (#Q2623).
    WorkFileAccess,
    // Work's parts of a member leaving and a project going (#Q2623), and
    // of a project merging into another (#Q2780).
    QuestMemberRemoval,
    QuestProjectDeletion,
    WorkProjectMerge,
    QuestAuthorshipController,
    EpicJobs,
    // Turns `@name` in a comment into a message. Injected by the quest and
    // feedback comment controllers.
    FeedbackRateLimiter,
    QuestCsvFormatter,
    EpicCsvFormatter,
    QuestService,
    QuestEventSources,
    // `quest.status_changed`, and the quest status a session wake reads
    // (#Q5804).
    QuestStatusEvents,
    // Quest reminders, a check of core's hourly job (#Q3893), and the
    // notifications they send; listed because nothing injects them.
    QuestReminders,
    QuestReminderNotifications,
    // Dated holds lifted by core's hourly job (#Q4408); listed because
    // nothing injects it.
    QuestHoldLifts,
    // Comments on the quests an agent job left open when it ends
    // unfinished (#Q4341); listed because nothing injects it.
    UnfinishedJobQuests,
    // A job's steps read from its quests, Plan's reader on core's
    // `AgentJobSteps` port (#Q4433); listed because nothing injects it.
    QuestJobSteps,
    AreaService,
    // What "open quests" means, shared by the sidebar badge, the dashboard
    // rail and the Active Quests tile — all three are visible together.
    OpenQuestScope,
    // One resolver per metric, plus the registry that groups a card list by
    // metric so N cards on one metric stay one query.
    ActiveQuestsMetric,
    HeldQuestsMetric,
    EpicProgressMetric,
    ReleaseProgressMetric,
    TagCompletionMetric,
    // What quests cost (#Q5138).
    CostPerQuestMetric,
    CostByAgentMetric,
    // The per-tag fold, shared by Reports > Quests and the tag card. No
    // `GROUP BY` reaches inside a JSON array in a text column, so there is
    // one in-memory tally and it lives here.
    QuestTagTallyService,
    UntriagedFeedbackMetric,
    // The flow tiles of #E77 (#Q2653), wrapping the Reports queries.
    DashboardFlowSeries,
    BurnupMetric,
    CompletedPerWeekMetric,
    CompletedThisWeekMetric,
    CycleTimeMetric,
    QuestBreakdownMetric,
    BoardColumnsMetric,
    // The plan tiles of #E77 (#Q2654).
    ReleaseOutlookMetric,
    ReleasesToPublishMetric,
    EpicsInFlightMetric,
    DraftEpicsMetric,
    // The "your work" tiles of #E77 (#Q2655).
    YourQuestsMetric,
    RemindersDueMetric,
    DueSoonMetric,
    RecentlyShippedMetric,
    // Work's "needs you" sources (#Q2656).
    WorkAttentionSources,
    // Controllers
    QuestAttachmentService,
    QuestQueryService,
    QuestUpdateService,
    QuestLifecycleService,
    QuestCommentService,
    FeedbackTriageService,
    QuestController,
    QuestAttachmentController,
    QuestCommentController,
    // What a quest cost (#E212).
    QuestUsageController,
    QuestUsageService,
    // An agent job's totals, on the quests it worked (#Q5135).
    QuestJobUsage,
    // The model price table, and Admin's page over it (#Q5136).
    ModelPriceService,
    AdminModelPriceController,
    FeedbackCommentController,
    ReleaseController,
    EpicController,
    EpicReviewController,
    AreaController,
    ProjectReportsController,
    ProjectReportsService,
    ProjectFlowReportService,
    ReportQuestReads,
    FeedbackPageName,
    ProjectReleasesReportService,
    ProjectFeedbackReportService,
    QuestFlowHistory,
    QuestFlowService,
    QuestHistoryEntries,
    QuestHoldTime,
    WorkErrorForwards,
    // The commits recorded on each quest, for live quests (#E154).
    PlanLiveQuestCommits,
    PlanLiveQuests,
    // A pushed commit naming #Q<n> lands on the quest (#Q3945).
    PlanCodeContext,
    PlanCommitReferences,
    PlanGitPushGuard,
    // A job's waiting question tags its quest (#Q5764).
    PlanQuestTags,
    WorkReportsOverview,
    KanbanController,
    FeedbackController,
  ],
});

// What code outside `src/` imports from this barrel: the entries, other
// packages and the specs (`apps/lore/test`, `apps/e2e`, Work's own `test/`).
// Everything else stays internal, reached by relative import.

export { feedbackOptionsAtom } from "./atoms/feedbackOptionsAtom.ts";
export { PlanCommitReferences } from "./services/PlanCommitReferences.ts";
export { PlanGitPushGuard } from "./services/PlanGitPushGuard.ts";
export { AreaController } from "./controllers/AreaController.ts";
export { EpicController } from "./controllers/EpicController.ts";
export { EpicReviewController } from "./controllers/EpicReviewController.ts";
export { FeedbackCommentController } from "./controllers/FeedbackCommentController.ts";
export { FeedbackController } from "./controllers/FeedbackController.ts";
export { KanbanController } from "./controllers/KanbanController.ts";
export { ProjectReportsController } from "./controllers/ProjectReportsController.ts";
export { QuestAttachmentController } from "./controllers/QuestAttachmentController.ts";
export { QuestAuthorshipController } from "./controllers/QuestAuthorshipController.ts";
export { QuestCommentController } from "./controllers/QuestCommentController.ts";
export { QuestController } from "./controllers/QuestController.ts";
export { QuestAttachmentService } from "./services/QuestAttachmentService.ts";
export { QuestCommentService } from "./services/QuestCommentService.ts";
export { QuestLifecycleService } from "./services/QuestLifecycleService.ts";
export { QuestQueryService } from "./services/QuestQueryService.ts";
export { QuestUpdateService } from "./services/QuestUpdateService.ts";
export { FeedbackTriageService } from "./services/FeedbackTriageService.ts";
export { QuestUsageController } from "./controllers/QuestUsageController.ts";
export { QuestUsageService } from "./services/QuestUsageService.ts";
export { AdminModelPriceController } from "./controllers/AdminModelPriceController.ts";
export { ModelPriceService } from "./services/ModelPriceService.ts";
export { QuestReminders } from "./services/QuestReminders.ts";
export { QuestHoldLifts } from "./services/QuestHoldLifts.ts";
export { ReleaseController } from "./controllers/ReleaseController.ts";
export { AreaService } from "./services/AreaService.ts";
export { PlanAudits } from "./services/PlanAudits.ts";
export { BoardRank } from "./services/BoardRank.ts";
export { EpicDependencyService } from "./services/EpicDependencyService.ts";
export { EpicProgressService } from "./services/EpicProgressService.ts";
export { FeedbackRateLimiter } from "./services/FeedbackRateLimiter.ts";
export { OpenQuestScope } from "./services/OpenQuestScope.ts";
export { EpicCsvFormatter } from "./services/EpicCsvFormatter.ts";
export { QuestCsvFormatter } from "./services/QuestCsvFormatter.ts";
export {
  EpicMarkdownWriter,
  type EpicExportInput,
} from "./services/EpicMarkdownWriter.ts";
export {
  QuestMarkdownWriter,
  type QuestExportInput,
} from "./services/QuestMarkdownWriter.ts";
export { QuestService } from "./services/QuestService.ts";
export { QuestDraftService } from "./services/QuestDraftService.ts";
export { QuestTagTallyService } from "./services/QuestTagTallyService.ts";
export { ReleaseContentService } from "./services/ReleaseContentService.ts";
export { ReleaseDraftService } from "./services/ReleaseDraftService.ts";
export {
  type ReleasePublishGuard,
  ReleasePublishGuards,
} from "./services/ReleasePublishGuards.ts";

export { EpicWorkflowService } from "./services/EpicWorkflowService.ts";
export { QuestLandingService } from "./services/QuestLandingService.ts";
export { EpicReviewService } from "./services/EpicReviewService.ts";
export { QuestFlowHistory } from "./services/QuestFlowHistory.ts";
export {
  type QuestFlowPoint,
  QuestFlowService,
} from "./services/QuestFlowService.ts";
export { ProjectReportsService } from "./services/ProjectReportsService.ts";
export { FeedbackAgentService } from "./services/FeedbackAgentService.ts";
export { PlanOutsideText } from "./services/PlanOutsideText.ts";
export { PlanPrompts } from "./services/PlanPrompts.ts";
export { filedQuestBranchRule } from "./prompts/filedQuestBranchRule.ts";
export { landingRule } from "./prompts/landingRule.ts";
export {
  type VerifyContext,
  verifyShort,
  verifyWords,
} from "./prompts/verifyWords.ts";
export { PlanCommentSubjects } from "./services/PlanCommentSubjects.ts";
export { QuestAgentController } from "./controllers/QuestAgentController.ts";
export { EpicAgentService } from "./services/EpicAgentService.ts";
export { QuestAgentService } from "./services/QuestAgentService.ts";
export type { QuestChange } from "./schemas/questChangeSchema.ts";
