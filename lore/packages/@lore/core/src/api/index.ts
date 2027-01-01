import { DiscordTransport, HttpDiscordTransport } from "@alepha/discord";
import { $module } from "alepha";
import {
  AlephaApiAnalyticsAdmin,
  AlephaApiAnalyticsRollup,
  AlephaApiAnalyticsTabs,
} from "alepha/api/analytics";
import { AuditService } from "alepha/api/audits";
import { filesOptions } from "alepha/api/files";
import { AlephaApiJobsQueue } from "alepha/api/jobs";
import {
  AlephaApiOrganizations,
  organizationConfigAtom,
  OrganizationPolicyProvider,
} from "alepha/api/organizations";
import { AlephaApiWebhooks } from "alepha/api/webhooks";
import { AlephaLock } from "alepha/lock";
import { AlephaRateLimit } from "alepha/rate-limit";
import { AlephaWebSocket } from "alepha/websocket";

import { LoreDiscordNotificationChannel } from "./channels/LoreDiscordNotificationChannel.ts";
import { AccountController } from "./controllers/AccountController.ts";
import { AdminAccountController } from "./controllers/AdminAccountController.ts";
import { AdminGitHubController } from "./controllers/AdminGitHubController.ts";
import { AdminMcpController } from "./controllers/AdminMcpController.ts";
import { AdminProjectController } from "./controllers/AdminProjectController.ts";
import { AdminReportController } from "./controllers/AdminReportController.ts";
import { AgentHostController } from "./controllers/AgentHostController.ts";
import { BuildReportController } from "./controllers/BuildReportController.ts";
import { BuildReportsController } from "./controllers/BuildReportsController.ts";
import { CodeRepositoryController } from "./controllers/CodeRepositoryController.ts";
import { DashboardController } from "./controllers/DashboardController.ts";
import { GitHubWebhookController } from "./controllers/GitHubWebhookController.ts";
import { HomeController } from "./controllers/HomeController.ts";
import { HostJobController } from "./controllers/HostJobController.ts";
import { InvitationController } from "./controllers/InvitationController.ts";
import { JobCiRunController } from "./controllers/JobCiRunController.ts";
import { LegalController } from "./controllers/LegalController.ts";
import { MachineController } from "./controllers/MachineController.ts";
import { MachineSocketController } from "./controllers/MachineSocketController.ts";
import { MemberFeedSocketController } from "./controllers/MemberFeedSocketController.ts";
import { NotificationPreferenceController } from "./controllers/NotificationPreferenceController.ts";
import { ProjectAnalyticsController } from "./controllers/ProjectAnalyticsController.ts";
import { ProjectCapabilityController } from "./controllers/ProjectCapabilityController.ts";
import { ProjectChannelController } from "./controllers/ProjectChannelController.ts";
import { ProjectController } from "./controllers/ProjectController.ts";
import { ProjectDashboardController } from "./controllers/ProjectDashboardController.ts";
import { ProjectEventController } from "./controllers/ProjectEventController.ts";
import { ProjectExportController } from "./controllers/ProjectExportController.ts";
import { ProjectGitHubController } from "./controllers/ProjectGitHubController.ts";
import {
  AdminMachineController,
  ProjectMachineController,
} from "./controllers/ProjectMachineController.ts";
import { ProjectMergeController } from "./controllers/ProjectMergeController.ts";
import { ProjectRankController } from "./controllers/ProjectRankController.ts";
import { ProjectReportController } from "./controllers/ProjectReportController.ts";
import { ProjectStatusBarController } from "./controllers/ProjectStatusBarController.ts";
import { ProjectThresholdController } from "./controllers/ProjectThresholdController.ts";
import { QualityController } from "./controllers/QualityController.ts";
import { QualityReportsController } from "./controllers/QualityReportsController.ts";
import { ReportController } from "./controllers/ReportController.ts";
import { ReportsOverviewController } from "./controllers/ReportsOverviewController.ts";
import { ResourceFilingController } from "./controllers/ResourceFilingController.ts";
import { SearchController } from "./controllers/SearchController.ts";
import { SubscriptionController } from "./controllers/SubscriptionController.ts";
import { UserBlockController } from "./controllers/UserBlockController.ts";
import { UserDockController } from "./controllers/UserDockController.ts";
import { UserPreferenceController } from "./controllers/UserPreferenceController.ts";
import { OrganizationHooks } from "./hooks/OrganizationHooks.ts";
import { UserDeletionHook } from "./hooks/UserDeletionHook.ts";
import { UserDockHooks } from "./hooks/UserDockHooks.ts";
import { AccountQuotaJobs } from "./jobs/AccountQuotaJobs.ts";
import { AgentAccountBackfillJobs } from "./jobs/AgentAccountBackfillJobs.ts";
import { BuildReportJobs } from "./jobs/BuildReportJobs.ts";
import { DefaultRankJobs } from "./jobs/DefaultRankJobs.ts";
import { GitHubCodeAccountBackfillJobs } from "./jobs/GitHubCodeAccountBackfillJobs.ts";
import { GitHubDeliveryJobs } from "./jobs/GitHubDeliveryJobs.ts";
import { GitLabDeliveryJobs } from "./jobs/GitLabDeliveryJobs.ts";
import { HostJobJobs } from "./jobs/HostJobJobs.ts";
import { HourlyJobs } from "./jobs/HourlyJobs.ts";
import { MachineAlertJobs } from "./jobs/MachineAlertJobs.ts";
import { MachineUpgradeJobs } from "./jobs/MachineUpgradeJobs.ts";
import { ProjectEventDeliveryJobs } from "./jobs/ProjectEventDeliveryJobs.ts";
import { ProjectEventJobs } from "./jobs/ProjectEventJobs.ts";
import { ProjectExportJobs } from "./jobs/ProjectExportJobs.ts";
import { QualityJobs } from "./jobs/QualityJobs.ts";
import { InboxFeedNotifications } from "./notifications/InboxFeedNotifications.ts";
import { InvitationNotifications } from "./notifications/InvitationNotifications.ts";
import { LoreInboxNotifications } from "./notifications/LoreInboxNotifications.ts";
import { NotificationHtmlEscaper } from "./notifications/NotificationHtmlEscaper.ts";
import { ProjectEventNotifications } from "./notifications/ProjectEventNotifications.ts";
import { PushUnreadCount } from "./notifications/PushUnreadCount.ts";
import { ReportNotifications } from "./notifications/ReportNotifications.ts";
import { AppSecurityProvider } from "./providers/AppSecurityProvider.ts";
import { LoreEmailShellProvider } from "./providers/LoreEmailShellProvider.ts";
import { LoreFileAccessProvider } from "./providers/LoreFileAccessProvider.ts";
import { LoreInboxRecipientProvider } from "./providers/LoreInboxRecipientProvider.ts";
import { LoreNotificationPreferences } from "./providers/LoreNotificationPreferences.ts";
import { LoreOrganizationPolicyProvider } from "./providers/LoreOrganizationPolicyProvider.ts";
import { CapabilityRegistry } from "./schemas/CapabilityRegistry.ts";
import { CoreDashboardMetrics } from "./schemas/CoreDashboardMetrics.ts";
import { MemberFeedChannels } from "./schemas/MemberFeedChannels.ts";
import { QualityDashboardMetrics } from "./schemas/QualityDashboardMetrics.ts";
import { QualityNumericCatalog } from "./schemas/QualityNumericCatalog.ts";
import { LorePermissions } from "./security/LorePermissions.ts";
import { LoreRankBounds } from "./security/LoreRankBounds.ts";
import { ProjectRankPresets } from "./security/ProjectRankPresets.ts";
import { AccountCreditEvents } from "./services/AccountCreditEvents.ts";
import { AccountCreditService } from "./services/AccountCreditService.ts";
import { AccountHomeGuards } from "./services/AccountHomeGuards.ts";
import { AccountProjectDeletion } from "./services/AccountProjectDeletion.ts";
import { AccountProjectEvents } from "./services/AccountProjectEvents.ts";
import { AccountProviderRegistry } from "./services/AccountProviderRegistry.ts";
import { AccountQuotaService } from "./services/AccountQuotaService.ts";
import { AccountService } from "./services/AccountService.ts";
import { AccountUsageRegistry } from "./services/AccountUsageRegistry.ts";
import { ActivityChannel } from "./services/ActivityChannel.ts";
import { ActivityFeedMetric } from "./services/ActivityFeedMetric.ts";
import { ActivityNames } from "./services/ActivityNames.ts";
import { AgentAccountBackfill } from "./services/AgentAccountBackfill.ts";
import { AgentAccountProviders } from "./services/AgentAccountProviders.ts";
import { AgentAccountService } from "./services/AgentAccountService.ts";
import { AgentHostService } from "./services/AgentHostService.ts";
import { AgentJobs } from "./services/AgentJobs.ts";
import { AgentJobSteps } from "./services/AgentJobSteps.ts";
import { AgentMemoryFolioPort } from "./services/AgentMemoryFolioPort.ts";
import { AnthropicKeyProbe } from "./services/AnthropicKeyProbe.ts";
import { BayRegistry } from "./services/BayRegistry.ts";
import { BayReleaseTarget } from "./services/BayReleaseTarget.ts";
import { BotSignatures } from "./services/BotSignatures.ts";
import { BranchJobs } from "./services/BranchJobs.ts";
import { BuildReportService } from "./services/BuildReportService.ts";
import { BuildReportsOverview } from "./services/BuildReportsOverview.ts";
import { BuiltinBotRegistry } from "./services/BuiltinBotRegistry.ts";
import { CardTileMetric } from "./services/CardTileMetric.ts";
import { ChannelRoomRegistry } from "./services/ChannelRoomRegistry.ts";
import { ChatRoomPosts } from "./services/ChatRoomPosts.ts";
import { ChatSkillDirectory } from "./services/ChatSkillDirectory.ts";
import { CodeAccountUsage } from "./services/CodeAccountUsage.ts";
import { CodeContextRegistry } from "./services/CodeContextRegistry.ts";
import { CodeForgeRegistry } from "./services/CodeForgeRegistry.ts";
import { CodeRepositoryService } from "./services/CodeRepositoryService.ts";
import { CommentReports } from "./services/CommentReports.ts";
import { CommentService } from "./services/CommentService.ts";
import { CommitReferenceRegistry } from "./services/CommitReferenceRegistry.ts";
import { ContentFilter } from "./services/ContentFilter.ts";
import { CopilotQuotaProbe } from "./services/CopilotQuotaProbe.ts";
import { CoreBuckets } from "./services/CoreBuckets.ts";
import { CoreDashboard } from "./services/CoreDashboard.ts";
import { CoreGitHubHandlers } from "./services/CoreGitHubHandlers.ts";
import { CoreProjectMerge } from "./services/CoreProjectMerge.ts";
import { CoverageThreshold } from "./services/CoverageThreshold.ts";
import { CredentialSealService } from "./services/CredentialSealService.ts";
import { DashboardAttentionRegistry } from "./services/DashboardAttentionRegistry.ts";
import { DashboardCardService } from "./services/DashboardCardService.ts";
import { DashboardMetricRegistry } from "./services/DashboardMetricRegistry.ts";
import { DashboardScopeService } from "./services/DashboardScopeService.ts";
import { DashboardSlotRegistry } from "./services/DashboardSlotRegistry.ts";
import { ErrorForwardRegistry } from "./services/ErrorForwardRegistry.ts";
import { ExportSourceRegistry } from "./services/ExportSourceRegistry.ts";
import { ForgeGitBranchChecker } from "./services/ForgeGitBranchChecker.ts";
import { ForgePushWebhookService } from "./services/ForgePushWebhookService.ts";
import { GitBranchRegistry } from "./services/GitBranchRegistry.ts";
import { GitHubAppService } from "./services/GitHubAppService.ts";
import { GitHubCodeAccountBackfill } from "./services/GitHubCodeAccountBackfill.ts";
import { GitHubCodeAccounts } from "./services/GitHubCodeAccounts.ts";
import { GitHubCodeForgeProvider } from "./services/GitHubCodeForgeProvider.ts";
import { GitHubDeliveryService } from "./services/GitHubDeliveryService.ts";
import { GitHubStateService } from "./services/GitHubStateService.ts";
import { GitHubWebhookHandlers } from "./services/GitHubWebhookHandlers.ts";
import { GitLabAddressPolicy } from "./services/GitLabAddressPolicy.ts";
import { GitLabCodeAccounts } from "./services/GitLabCodeAccounts.ts";
import { GitLabCodeForgeProvider } from "./services/GitLabCodeForgeProvider.ts";
import { GitLabDeliveryService } from "./services/GitLabDeliveryService.ts";
import { GitLabRepositoryService } from "./services/GitLabRepositoryService.ts";
import { GitPushGuardRegistry } from "./services/GitPushGuardRegistry.ts";
import { HostJobLogService } from "./services/HostJobLogService.ts";
import { HostJobPokeService } from "./services/HostJobPokeService.ts";
import { HostJobQueueService } from "./services/HostJobQueueService.ts";
import { HostJobs } from "./services/HostJobs.ts";
import { HostJobService } from "./services/HostJobService.ts";
import { HostJobSpecService } from "./services/HostJobSpecService.ts";
import { HostJobStateService } from "./services/HostJobStateService.ts";
import { HostsMetric } from "./services/HostsMetric.ts";
import { HostStatsMetric } from "./services/HostStatsMetric.ts";
import { HostUnitsMetric } from "./services/HostUnitsMetric.ts";
import { HourlyChecks } from "./services/HourlyChecks.ts";
import { JobCiRunRegistry } from "./services/JobCiRunRegistry.ts";
import { JobKeyService } from "./services/JobKeyService.ts";
import { JobSessions } from "./services/JobSessions.ts";
import { Lander } from "./services/Lander.ts";
import { LegalPages } from "./services/LegalPages.ts";
import { LiveQuestRegistry } from "./services/LiveQuestRegistry.ts";
import { LoreAudits } from "./services/LoreAudits.ts";
import { LoreAuditService } from "./services/LoreAuditService.ts";
import { MachineAlerts } from "./services/MachineAlerts.ts";
import { MachineAuth } from "./services/MachineAuth.ts";
import { MachineAutoUpgrade } from "./services/MachineAutoUpgrade.ts";
import { MachineCommandService } from "./services/MachineCommandService.ts";
import { MachineCommandTransport } from "./services/MachineCommandTransport.ts";
import { MachineConsoleService } from "./services/MachineConsoleService.ts";
import { MachineGaugeSeries } from "./services/MachineGaugeSeries.ts";
import { MachineHomeGuards } from "./services/MachineHomeGuards.ts";
import { MachineMetrics } from "./services/MachineMetrics.ts";
import { MachineProjectEvents } from "./services/MachineProjectEvents.ts";
import { MachineProjectMerge } from "./services/MachineProjectMerge.ts";
import { MachineReadAccess } from "./services/MachineReadAccess.ts";
import { MachineService } from "./services/MachineService.ts";
import { MachineTokenService } from "./services/MachineTokenService.ts";
import { MachineUsageRegistry } from "./services/MachineUsageRegistry.ts";
import { McpProjectScope } from "./services/McpProjectScope.ts";
import { MemberFeed } from "./services/MemberFeed.ts";
import { MemberFeedHandlers } from "./services/MemberFeedHandlers.ts";
import { MentionEvents } from "./services/MentionEvents.ts";
import { MentionNotifier } from "./services/MentionNotifier.ts";
import { MentionProjectDeletion } from "./services/MentionProjectDeletion.ts";
import { MomentumMetric } from "./services/MomentumMetric.ts";
import { NeedsYouMetric } from "./services/NeedsYouMetric.ts";
import { NoteMetric } from "./services/NoteMetric.ts";
import { ProjectActivityService } from "./services/ProjectActivityService.ts";
import { ProjectArchiveGuard } from "./services/ProjectArchiveGuard.ts";
import { ProjectAudience } from "./services/ProjectAudience.ts";
import { ProjectBotDirectory } from "./services/ProjectBotDirectory.ts";
import { ProjectBuildReportService } from "./services/ProjectBuildReportService.ts";
import { ProjectCacheSync } from "./services/ProjectCacheSync.ts";
import { ProjectChannelService } from "./services/ProjectChannelService.ts";
import { ProjectDashboardBoardService } from "./services/ProjectDashboardBoardService.ts";
import { ProjectDashboardCardService } from "./services/ProjectDashboardCardService.ts";
import { ProjectDashboardPresets } from "./services/ProjectDashboardPresets.ts";
import { ProjectDashboardService } from "./services/ProjectDashboardService.ts";
import { ProjectEventCatalog } from "./services/ProjectEventCatalog.ts";
import { ProjectEventCatalogService } from "./services/ProjectEventCatalogService.ts";
import { ProjectEventDelivery } from "./services/ProjectEventDelivery.ts";
import { ProjectEventFilters } from "./services/ProjectEventFilters.ts";
import { ProjectEventReader } from "./services/ProjectEventReader.ts";
import { ProjectEvents } from "./services/ProjectEvents.ts";
import { ProjectLimits } from "./services/ProjectLimits.ts";
import { ProjectMembershipService } from "./services/ProjectMembershipService.ts";
import { ProjectMomentumService } from "./services/ProjectMomentumService.ts";
import { ProjectOverviewService } from "./services/ProjectOverviewService.ts";
import { ProjectQualityReportService } from "./services/ProjectQualityReportService.ts";
import { ProjectRecipients } from "./services/ProjectRecipients.ts";
import { ProjectReportRegistry } from "./services/ProjectReportRegistry.ts";
import { ProjectRepositoryService } from "./services/ProjectRepositoryService.ts";
import { ProjectRoster } from "./services/ProjectRoster.ts";
import { ProjectSecurityService } from "./services/ProjectSecurityService.ts";
import { ProjectStatusBarService } from "./services/ProjectStatusBarService.ts";
import { ProjectThresholds } from "./services/ProjectThresholds.ts";
import { PromptRegistry } from "./services/PromptRegistry.ts";
import { QualityNumericMetrics } from "./services/QualityNumericMetrics.ts";
import { QualityProjectEvents } from "./services/QualityProjectEvents.ts";
import { QualityProjectMerge } from "./services/QualityProjectMerge.ts";
import { QualityReportsOverview } from "./services/QualityReportsOverview.ts";
import { QualityService } from "./services/QualityService.ts";
import { QualityTrendMetric } from "./services/QualityTrendMetric.ts";
import { QuestStatusPort } from "./services/QuestStatusPort.ts";
import { QuestTagRegistry } from "./services/QuestTagRegistry.ts";
import { ReportService } from "./services/ReportService.ts";
import { ReportsOverviewRegistry } from "./services/ReportsOverviewRegistry.ts";
import { ReportsPages } from "./services/ReportsPages.ts";
import { ReportsPeriods } from "./services/ReportsPeriods.ts";
import { ReportStatistics } from "./services/ReportStatistics.ts";
import { ReportSubjects } from "./services/ReportSubjects.ts";
import { ResourceLinkService } from "./services/ResourceLinkService.ts";
import { RetiredHostTable } from "./services/RetiredHostTable.ts";
import { RunKeyService } from "./services/RunKeyService.ts";
import { RunningJobCounts } from "./services/RunningJobCounts.ts";
import { SubscriptionService } from "./services/SubscriptionService.ts";
import { UserBlockService } from "./services/UserBlockService.ts";
import { UserDockService } from "./services/UserDockService.ts";
import { UserPreferenceService } from "./services/UserPreferenceService.ts";

/**
 * The server half of `@lore/core`, the glue: projects, capabilities, ranks and permissions, notifications, audits, the resource registry and its link graph, search, the dashboard, reports, agent prompts and the web shell.
 *
 * It imports no other `@lore` package: work, knowledge and deploy depend on it, and it never depends on them (`check:conventions`).
 *
 * Registered by `apps/lore/src/main.server.ts`, after every entry-level
 * substitution.
 *
 * @module
 */
export const LoreCoreApi = $module({
  name: "lore.core.api",
  // `$analytics()` (used by `ProjectAnalytics` and `DeployAnalytics`) auto-wires `AlephaApiAnalytics`
  // itself the moment a dataset is injected — the same module-tagging
  // mechanism `$repository` uses for `AlephaOrm`. The hourly retention sweep
  // does not: `AnalyticsRollupJobs` lives in the separate `AlephaApiAnalyticsRollup`
  // module specifically so declaring a dataset never forces a database
  // connection onto an app that has none. Both `sigil_views` and
  // `sigil_vitals` declare `retention.hot`, so this import is required, not
  // optional — without it the sweep never runs and the raw tables grow
  // forever with no error (see `AnalyticsRetentionGuard`'s boot warning).
  // `AlephaApiAnalyticsAdmin` is the opt-in admin query surface behind
  // `admin:analytics:read` — it feeds the /admin/analytics page.
  //
  // `AlephaApiOrganizations` owns the membership, rank, and invitation
  // lifecycle. Lore supplies the project-specific policy and notifications.
  imports: [
    // The hosts and member-feed websockets (epic #20, #Q4759), core's since
    // #E166. Runs over Redis pub/sub across replicas, or in-process on SQLite.
    AlephaWebSocket,
    // `$lock` on the copy of a computed board (`ProjectDashboardBoardService`):
    // Redis across replicas, in-process on SQLite.
    AlephaLock,
    // `$rateLimit` on `HostController.refreshHost` and chat typing.
    AlephaRateLimit,
    AlephaApiAnalyticsRollup,
    AlephaApiAnalyticsAdmin,
    // The questions an admin saves as tabs of that page (#Q6252). Owns the
    // table `analytics_tabs`; writing needs `admin:analytics:write`.
    AlephaApiAnalyticsTabs,
    // Offloads `$job` execution (such as `deploys.run`) from the request path
    // and distributes work across replicas over Redis (or in-process via
    // `MemoryQueueProvider` on SQLite, `alepha dev` and tests). Durability is
    // unchanged either way: the outbox row is the guarantee and the
    // reconciliation sweep is the backstop.
    AlephaApiJobsQueue,
    // Registering this module installs the grants provider used by
    // `$ownsOrganization`, before the controllers whose gates depend on it.
    AlephaApiOrganizations,
    // Webhook channels (#Q3900): a subscription calls an endpoint of the
    // framework's `$webhook`. Brings `webhook_endpoints`,
    // `webhook_deliveries`, its admin routes and its jobs; its purge runs on
    // `0 * * * *`.
    AlephaApiWebhooks,
  ],
  services: [
    // Every bucket of the package, at boot: an upload looks its bucket up
    // by name, and the controllers that use one stay pure (#Q3404).
    CoreBuckets,
    // The Bay release a host upgrade targets (#E152), core's since #E166.
    BayReleaseTarget,
    BayRegistry,
    // The host project events (#Q4115): Core, so they exist with Ship off.
    // The account project events, every provider (#Q5082).
    AccountProjectEvents,
    // A host's machine secret, minted and verified (#E166). Deliberately not
    // `SigilTokenService` with a different table, see its doc: the two
    // credentials are one grep apart and mean different things.
    // A cloudflare token is pasted rather than minted, so it is sealed and
    // replayed rather than hashed and forgotten (#1631). Registered before
    // it has a writer: the sealer exists first, so no plaintext credential
    // is ever written even once. Listed by core since #E166, as its users
    // (HostService) are.
    CredentialSealService,
    // The seam the hosts websocket fills in. This default transport reaches
    // nothing, the correct behaviour of a Lore with no socket wired: commands
    // wait as `pending` for the machine's next connect. `main.server.ts`
    // substitutes the real one before this module registers.
    // The host registries a module fills (#E166, #Q4098): what points at a
    // host, what its type does, and the command kinds core does not handle.
    // Declares the `$realm`. Nothing injects it — it must be listed here
    // explicitly or the realm (and every permission) is never registered.
    AppSecurityProvider,
    // Declares every `$permission`. Nothing injects it either: the strings
    // reach the registry through `$secure()` anyway, and what this class adds
    // is their LABELS and their group order - which the rank matrix renders
    // from. Unlisted, the matrix would show raw `group:name` strings in
    // whatever order the gates happened to run.
    LorePermissions,
    // Declares the $audit types. Nothing but the controllers inject it, and
    // they inject it lazily - listed here so the types are registered at
    // boot and the admin filter offers them before any row exists.
    LoreAudits,
    ProjectSecurityService,
    ProjectArchiveGuard,
    CapabilityRegistry,
    // Substituted for the framework's `FileAccessProvider` in
    // `main.server.ts`. Listed here only so DI scanning sees the class.
    LoreFileAccessProvider,
    ResourceLinkService,
    // Declares the `$invitationResource` for `resourceType: "project"`.
    // Nothing injects it, so like `AppSecurityProvider` it has to be listed
    // or the resolver is never registered and every invitation 404s.
    // Declares the `$rankResource` for `type: "project"`, for the same
    // reason: unlisted, the ranks module knows about no scope at all and
    // every `requires` allows.
    ProjectRankPresets,
    UserDeletionHook,
    OrganizationHooks,
    // Keeps Viewer inside its allowlist while a project is open; nothing
    // injects it.
    // Registers its project deletion step; nothing injects it.
    // Registers core's project merge step (#Q2782); nothing injects it.
    CoreProjectMerge,
    // The shared `comments` table (#E185): listed so the table is there
    // whichever package registers the first subject.
    CommentService,
    // Reports of messages and comments, and the blocked words (#Q6165).
    // `CommentReports` registers itself; Chat registers its messages.
    ContentFilter,
    ReportSubjects,
    CommentReports,
    ReportNotifications,
    ReportService,
    ReportController,
    AdminReportController,
    // Who blocked whom (#Q6166): direct messages and mentions ask it.
    UserBlockService,
    UserBlockController,
    // `@name` in a comment of any thread (#E185).
    MentionNotifier,
    // Registers the personal `mention` event and writes a joining member's
    // default subscription to it (#Q4802).
    MentionEvents,
    ProjectChannelController,
    // Registers the configured channels as notification channel instances
    // (#Q3614); nothing else may inject it before an event is delivered.
    ProjectChannelService,
    // The `discord` notification channel: listed, not merely injected,
    // since the notification registry finds only instantiated channels.
    LoreDiscordNotificationChannel,
    ProjectEventJobs,
    ProjectEventCatalog,
    ProjectEvents,
    // Subscriptions and their delivery (#Q3890): the job is listed so the
    // queue knows it, the templates so the notification registry does.
    ProjectEventDelivery,
    ProjectEventDeliveryJobs,
    ProjectEventNotifications,
    PushUnreadCount,
    ProjectRecipients,
    // The alert thresholds (#Q3894), core's since #E162: Build checks
    // coverage, Ship open errors.
    ProjectThresholds,
    ProjectThresholdController,
    SubscriptionService,
    SubscriptionController,
    // The hourly job and its registry of checks (#Q3893).
    HourlyChecks,
    HourlyJobs,
    // Project exports (#E198): the kinds' registry, the job that builds a
    // bundle and prunes expired rows, and the routes.
    ExportSourceRegistry,
    ProjectExportJobs,
    ProjectExportController,
    // The catalog as a project sees it, and the filter pickers (#Q3892).
    ProjectEventCatalogService,
    ProjectEventFilters,
    ProjectEventController,
    ProjectEventReader,
    // The nightly backfill of the Admin and Viewer ranks; nothing injects it.
    DefaultRankJobs,
    InvitationNotifications,
    // The unread total, pushed live to the member's tabs on every inbox
    // change; nothing injects it.
    InboxFeedNotifications,
    // The inbox half: two templates, and the one HTML escaper the four
    // notification classes share.
    LoreInboxNotifications,
    NotificationHtmlEscaper,
    // Who is in a project, as one read, for everything that writes to
    // people. One question, not two.
    ProjectRoster,
    // Substituted for the framework's `NotificationInboxRecipientProvider`
    // in `main.server.ts`. Listed here only so DI scanning sees the class,
    // the same arrangement `LoreFileAccessProvider` has.
    LoreEmailShellProvider,
    LoreInboxRecipientProvider,
    // Substituted for the framework's `NotificationPreferenceProvider` in
    // `main.server.ts`, same arrangement.
    LoreNotificationPreferences,
    NotificationPreferenceController,
    ActivityChannel,
    ErrorForwardRegistry,
    // Which deployed copy runs a quest's commits (#E154): Plan registers the
    // recorded commits, Ship the reads.
    LiveQuestRegistry,
    // The port host jobs start through (#Q3984).
    HostJobs,
    // What runs in each project, for the rail and Home (#Q6105).
    RunningJobCounts,
    // The Go Bay's emptied tables, declared and never read; nothing
    // injects it.
    RetiredHostTable,
    // The queues behind a host (#E166, core's since #Q4100): commands pushed
    // over the connection, one-shot jobs registered on the port above (the
    // agent jobs of #E163), their sweeps and the jobs pages' endpoints.
    // What a host IS, its inventory, its upgrade, and its lifecycle (#E166,
    // #Q4099): the cascade anchor kept on the home project's owner (#Q3278),
    // the overdue sweep (#Q3138), the refusal to delete a project that is
    // a host's home (#Q3280), and the host part of a project merge and
    // deletion. Nothing injects the hooks, guards and steps.
    // The monitor role (#E166, #Q4101): a host's stats, its offline and
    // online alerts, and the hosts card's resolver.
    // Lore lands the Quest Flow branches its quests leave (#E246).
    Lander,
    HostsMetric,
    HostStatsMetric,
    HostUnitsMetric,
    // The host's HTTP, socket and pull surface (#E166, #Q4117): managing,
    // lending, enrolling and commanding a host, the machine's websocket and
    // the transport that pushes over it (substituted for
    // `HostCommandTransport` in `main.server.ts`), and the result and job
    // pulls. Ship keeps the deploy pulls (`HostPullController`).
    // Agent accounts (#Q4635, epic #E187): what a project's jobs sign an
    // agent CLI in with, sealed, lent like hosts.
    AgentAccountService,
    // Since #Q4960 they are accounts of provider claude or copilot: the
    // providers register themselves, and the backfill copies the legacy
    // table, at the first read and nightly.
    AgentAccountProviders,
    // Checks a claude API key with Anthropic (#Q5116).
    AnthropicKeyProbe,
    CopilotQuotaProbe,
    // Copies the legacy `agent_accounts` rows into accounts, at the first
    // read and nightly: an instance that has not run it keeps its accounts
    // there until it does.
    AgentAccountBackfill,
    AccountQuotaJobs,
    AgentAccountBackfillJobs,
    // Accounts (#E206, folio #F1596): every external provider's credential
    // a project holds, by capability. The registries are filled by the
    // modules that bring a provider or a use; the guard and the step
    // register themselves.
    AccountProviderRegistry,
    AccountUsageRegistry,
    // Repositories connected through a `code` account (#E208).
    CodeAccountUsage,
    CodeForgeRegistry,
    // GitHub as a code account and a forge (#Q4970): the provider, the
    // adapter, and the backfill of connections made before accounts.
    GitHubCodeAccounts,
    GitHubCodeForgeProvider,
    GitHubCodeAccountBackfill,
    GitHubCodeAccountBackfillJobs,
    // GitLab as a code account and a forge (#Q4971): gitlab.com and
    // self-hosted, its routed webhooks and their sweep.
    GitLabCodeAccounts,
    GitLabCodeForgeProvider,
    GitLabRepositoryService,
    GitLabDeliveryService,
    GitLabDeliveryJobs,
    CodeRepositoryService,
    CodeRepositoryController,
    AccountService,
    AccountQuotaService,
    AccountCreditService,
    AccountCreditEvents,
    AccountController,
    AdminAccountController,
    AccountHomeGuards,
    AccountProjectDeletion,
    // Clears the text its mentions quote from the inboxes (#Q6220).
    MentionProjectDeletion,
    // Machines (#E205): the TypeScript Bay's link, beside the hosts' one
    // until the Go Bay goes.
    MachineTokenService,
    MachineAuth,
    MachineCommandTransport,
    MachineCommandService,
    MachineReadAccess,
    MachineMetrics,
    MachineGaugeSeries,
    MachineService,
    MachineProjectEvents,
    MachineAlerts,
    MachineAlertJobs,
    MachineController,
    MachineSocketController,
    MachineProjectMerge,
    MachineHomeGuards,
    // What members do with machines (#Q4951): the page, the CLI, the MCP.
    MachineUsageRegistry,
    MachineConsoleService,
    MachineAutoUpgrade,
    MachineUpgradeJobs,
    ProjectMachineController,
    AdminMachineController,
    // A member's live feed (#Q4759): one socket per tab, every package.
    MemberFeedChannels,
    MemberFeedSocketController,
    MemberFeedHandlers,
    MemberFeed,
    ProjectAudience,
    HostJobStateService,
    HostJobSpecService,
    HostJobLogService,
    HostJobPokeService,
    HostJobQueueService,
    HostJobService,
    HostJobJobs,
    HostJobController,
    // The CI runs agent jobs start: Build and Ship register their CI (#E266).
    JobCiRunRegistry,
    JobCiRunController,
    // Agent hosts (#Q3985, core since #Q4891): host reads and role work with
    // `prompts` off so host-backed chat does not depend on Prompts.
    AgentHostService,
    AgentHostController,
    // The GitHub integration (epic #E177): the instance App, its admin page
    // and its webhook endpoint (#Q4360). The services are listed so their
    // tables exist at boot, whichever request first reaches them.
    GitHubAppService,
    GitHubStateService,
    AdminGitHubController,
    GitHubWebhookController,
    // A project's repository (#Q4362).
    ProjectRepositoryService,
    ProjectGitHubController,
    // Deliveries: stored, handled by the events packages register, swept
    // and redelivered (#Q4364). Core's own handlers keep connections in step.
    GitHubWebhookHandlers,
    // Pushes and ended workflow runs from the forges (#E246).
    ForgePushWebhookService,
    GitHubDeliveryService,
    GitHubDeliveryJobs,
    CoreGitHubHandlers,
    // Pull requests' state from GitHub (#Q4367): rows, the checks rollup,
    // the listeners Plan fills, and the read beside a quest's records.
    // Desktop project status bar (#Q5518): PRs, default agent quota, machines
    // and latest quality coverage in one lightweight permission-aware read.
    ProjectStatusBarService,
    ProjectStatusBarController,
    // Job keys (#Q3995): the credential a host job holds, its pins checked on
    // every MCP call and git request it makes. Registers the port's issuer.
    JobKeyService,
    // Run keys (#Q5852): the API credential of a protected CI job or a
    // prompt run, pinned to its project on every route it may reach.
    RunKeyService,
    // The port agent jobs start through (#Q3988): `@lore/prompts`
    // registers its runner (#E175).
    AgentJobs,
    // The port a job's steps are read through (#Q4433): Plan registers its
    // reader over the quests.
    AgentJobSteps,
    // The port bot memory reads/writes Remember folios through (#Q4897).
    AgentMemoryFolioPort,
    // The port a session wake reads a quest's status through (#Q5804).
    QuestStatusPort,
    ChatRoomPosts,
    ChatSkillDirectory,
    JobSessions,
    // The built-in bots (#E240): `lore`, `runner` and the modules' own, and
    // the port their per-project overrides are read through.
    BuiltinBotRegistry,
    // Which bot made a write (#E251), and the port it reads a project's own
    // bots through.
    ProjectBotDirectory,
    BotSignatures,
    // Prompts (#E174): the built-ins Plan registers. The engine is
    // `@lore/prompts`' (#E175).
    PromptRegistry,
    // Commits a push names a quest in (#Q3945): Plan records, Build calls.
    ChannelRoomRegistry,
    BranchJobs,
    CodeContextRegistry,
    CommitReferenceRegistry,
    GitBranchRegistry,
    ForgeGitBranchChecker,
    GitPushGuardRegistry,
    QuestTagRegistry,
    McpProjectScope,
    ProjectLimits,
    ProjectCacheSync,
    // Where a GitLab account's requests may go (#Q5180): its parameter
    // boots with the module.
    GitLabAddressPolicy,
    // The instance's legal pages (#Q5022): the parameter the admin writes
    // them in, and the anonymous reads the public pages render.
    LegalPages,
    LegalController,
    // Names the values of the datasets on the admin analytics page (#Q6251).
    ActivityNames,
    ProjectAnalyticsController,
    ProjectReportController,
    // Quality (#Q3070), a part of Reports since Build went (#Q4217): the
    // runs CI pushes, their tab, tiles, event, merge step and summary line.
    // The event, summary and merge step register themselves; nothing
    // injects them.
    QualityProjectEvents,
    QualityReportsOverview,
    QualityProjectMerge,
    QualityDashboardMetrics,
    QualityTrendMetric,
    QualityNumericCatalog,
    QualityNumericMetrics,
    QualityJobs,
    QualityService,
    // What a verification took and its builds weigh (#Q6817).
    BuildReportJobs,
    BuildReportService,
    BuildReportController,
    BuildReportsOverview,
    BuildReportsController,
    ProjectBuildReportService,
    CoverageThreshold,
    ProjectQualityReportService,
    QualityController,
    QualityReportsController,
    ProjectReportRegistry,
    ReportsPages,
    ReportsPeriods,
    ReportStatistics,
    ReportsOverviewController,
    ReportsOverviewRegistry,
    // The dashboard: the membership gate every card scope goes through, and
    // card storage. The declarative registry (`DashboardMetricCatalog`) is
    // browser-safe and constructed by whatever injects it; each module
    // registers its descriptors from both its api and its web module.
    DashboardScopeService,
    DashboardCardService,
    // The project board's own storage. A second table rather than a branch
    // inside the one above: the configuration belongs to the project, so
    // every query here names a project and none of them names a user.
    ProjectDashboardBoardService,
    ProjectDashboardCardService,
    ProjectDashboardPresets,
    ProjectDashboardService,
    DashboardMetricRegistry,
    DashboardSlotRegistry,
    // "Needs you" (#Q2656): core's own metric over the modules' sources.
    DashboardAttentionRegistry,
    CoreDashboardMetrics,
    NeedsYouMetric,
    // The core tiles of #Q2659, and the momentum read Home shares.
    ProjectMomentumService,
    ActivityFeedMetric,
    MomentumMetric,
    NoteMetric,
    CardTileMetric,
    CoreDashboard,
    ProjectMembershipService,
    ProjectActivityService,
    ProjectOverviewService,
    ProjectController,
    // The landing page's own reads: the momentum bars and the activity panel.
    // Off `ProjectController` because neither is about one project, and off
    // `getHomeOverview` because that endpoint fills an atom every page holds.
    HomeController,
    ProjectCapabilityController,
    ProjectRankController,
    ResourceFilingController,
    InvitationController,
    AdminProjectController,
    ProjectMergeController,
    // What the MCP surface is asked for, over time (#E65). Admin rather than
    // a project page: a tool call is not scoped to a project.
    AdminMcpController,
    SearchController,
    DashboardController,
    // The project board. A second controller rather than a branch inside the
    // one above: every path here hangs off `/projects/:projectId` and is
    // gated by `$ownsProject`, where home's hang off `/me` and cannot be.
    ProjectDashboardController,
    // Each user's dock of pinned projects (#E139): the rail's order.
    UserDockService,
    UserDockController,
    UserDockHooks,
    // Each user's preferences kept on the server (#Q4417): the Quests
    // table's state, so it follows the reader to another device.
    UserPreferenceService,
    UserPreferenceController,
  ],
  register: (alepha) => {
    // The Discord transport a channel's test post and delivery go through
    // (#Q3614, #Q3615). Optional, so a spec or the e2e server substitutes
    // `MemoryDiscordTransport` first.
    alepha.with({
      optional: true,
      provide: DiscordTransport,
      use: HttpDiscordTransport,
    });
    // Registered before any module, so these substitutions land before the
    // first `$audit` user or organization policy reader is constructed.
    alepha.with({
      provide: OrganizationPolicyProvider,
      use: LoreOrganizationPolicyProvider,
    });
    alepha.with({ provide: AuditService, use: LoreAuditService });
    alepha.store.set(organizationConfigAtom, {
      ...alepha.store.get(organizationConfigAtom),
      memberPermissions: LorePermissions.MEMBER_DEFAULT,
      floor: LorePermissions.FLOOR,
      ownerOnly: LoreRankBounds.NEVER_GRANTED,
      // An instance admin is a stranger to a project they have not joined
      // (#Q4538): every organization gate, the framework's member, rank and
      // invitation routes included, lets in the system user alone.
      privileged: "identity",
      // Every project holds these four, renamable and never deleted (#Q3736).
      builtinRanks: [...LoreRankBounds.BUILTIN_RANKS],
      // Admin is read from the code until somebody edits it, like Member, so
      // a permission declared later reaches every Admin nobody touched
      // (#Q3920). Viewer stays a seeded row: its default is narrowed per
      // project by capability.
      defaultRanks: [
        {
          key: "admin",
          name: ProjectRankPresets.NAMES.admin,
          permissions: ProjectRankPresets.ADMIN,
        },
      ],
    });
    alepha.store.set(filesOptions, {
      ...alepha.store.get(filesOptions),
      maxTotalSize: 10 * 1024,
      maxUserSize: 250,
    });
  },
});

// ---- re-exports, generated by the extraction (#E75) ----

export { AdminGitHubController } from "./controllers/AdminGitHubController.ts";
export { AdminMcpController } from "./controllers/AdminMcpController.ts";
export { GitHubWebhookController } from "./controllers/GitHubWebhookController.ts";
export { ProjectGitHubController } from "./controllers/ProjectGitHubController.ts";
export { ProjectRepositoryService } from "./services/ProjectRepositoryService.ts";
export { CodeAccountUsage } from "./services/CodeAccountUsage.ts";
export { GitHubCodeAccountBackfill } from "./services/GitHubCodeAccountBackfill.ts";
export { GitHubCodeAccounts } from "./services/GitHubCodeAccounts.ts";
export { GitHubCodeForgeProvider } from "./services/GitHubCodeForgeProvider.ts";
export { GitHubCodeAccountBackfillJobs } from "./jobs/GitHubCodeAccountBackfillJobs.ts";
export { GitLabDeliveryJobs } from "./jobs/GitLabDeliveryJobs.ts";
export { CodeRepositoryController } from "./controllers/CodeRepositoryController.ts";
export {
  GitLabClient,
  type GitLabProject,
  type GitLabTokenSelf,
} from "./services/GitLabClient.ts";
export { GitLabAddressPolicy } from "./services/GitLabAddressPolicy.ts";
export { GitLabCodeAccounts } from "./services/GitLabCodeAccounts.ts";
export { GitLabCodeForgeProvider } from "./services/GitLabCodeForgeProvider.ts";
export {
  GitLabDeliveryService,
  type GitLabDeliveryAnswer,
} from "./services/GitLabDeliveryService.ts";
export { GitLabRepositoryService } from "./services/GitLabRepositoryService.ts";
export { CodeRepositoryService } from "./services/CodeRepositoryService.ts";
export { GitLabTransport } from "./services/GitLabTransport.ts";
export {
  type CodeForgeCompareResult,
  type CodeForgeGitToken,
  type CodeForgeProjectConfig,
  type CodeForgeProvider,
  CodeForgeRegistry,
  type CodeForgeRepository,
  type CodeForgeWebhookInput,
} from "./services/CodeForgeRegistry.ts";
export { ProjectStatusBarController } from "./controllers/ProjectStatusBarController.ts";
export { ProjectStatusBarService } from "./services/ProjectStatusBarService.ts";
export {
  GitHubAppService,
  type GitHubAppCredentials,
} from "./services/GitHubAppService.ts";
export {
  AgentJobGitHub,
  type AgentJobGitHubCredential,
} from "./services/AgentJobGitHub.ts";
export { GitHubAppJwt } from "./services/GitHubAppJwt.ts";
export {
  GitHubClient,
  type GitHubAnswer,
  type GitHubAuth,
  type GitHubRepository,
} from "./services/GitHubClient.ts";
export {
  GitHubDeliveryService,
  type GitHubStoreAnswer,
} from "./services/GitHubDeliveryService.ts";
export { GitHubKeyFormat } from "./services/GitHubKeyFormat.ts";
export { GitHubText } from "./services/GitHubText.ts";
export {
  GitHubWebhookHandlers,
  type GitHubWebhookContext,
  type GitHubWebhookHandler,
} from "./services/GitHubWebhookHandlers.ts";
export {
  GitHubTokenService,
  type GitHubBotIdentity,
  type GitHubInstallationToken,
  type GitHubPermissions,
} from "./services/GitHubTokenService.ts";
export { GitHubStateService } from "./services/GitHubStateService.ts";
export {
  GitHubTransport,
  type GitHubHttpRequest,
  type GitHubHttpResponse,
} from "./services/GitHubTransport.ts";
export { GitHubWebhookReceiver } from "./services/GitHubWebhookReceiver.ts";
export { GitHubWebhookSignature } from "./services/GitHubWebhookSignature.ts";
export { AdminProjectController } from "./controllers/AdminProjectController.ts";
export { DashboardController } from "./controllers/DashboardController.ts";
export { HomeController } from "./controllers/HomeController.ts";
export { LegalController } from "./controllers/LegalController.ts";
export { InvitationController } from "./controllers/InvitationController.ts";
export { NotificationPreferenceController } from "./controllers/NotificationPreferenceController.ts";
export { ProjectCapabilityController } from "./controllers/ProjectCapabilityController.ts";
export { ProjectActivityService } from "./services/ProjectActivityService.ts";
export { ProjectMembershipService } from "./services/ProjectMembershipService.ts";
export { ProjectOverviewService } from "./services/ProjectOverviewService.ts";
export { ProjectController } from "./controllers/ProjectController.ts";
export { ProjectDashboardController } from "./controllers/ProjectDashboardController.ts";
export { ProjectRankController } from "./controllers/ProjectRankController.ts";
export { ResourceFilingController } from "./controllers/ResourceFilingController.ts";
export { SearchController } from "./controllers/SearchController.ts";
export { UserDockController } from "./controllers/UserDockController.ts";
export { UserPreferenceController } from "./controllers/UserPreferenceController.ts";
export { UserDeletionHook } from "./hooks/UserDeletionHook.ts";
export { LoreInboxNotifications } from "./notifications/LoreInboxNotifications.ts";
export { NotificationHtmlEscaper } from "./notifications/NotificationHtmlEscaper.ts";
export { AppSecurityProvider } from "./providers/AppSecurityProvider.ts";
export { LoreFileAccessProvider } from "./providers/LoreFileAccessProvider.ts";
export { LoreEmailShellProvider } from "./providers/LoreEmailShellProvider.ts";
export { LoreInboxRecipientProvider } from "./providers/LoreInboxRecipientProvider.ts";
export { LoreNotificationPreferences } from "./providers/LoreNotificationPreferences.ts";
export {
  type ResourceRef,
  ResourceRegistry,
} from "./resources/ResourceRegistry.ts";
export { SearchPreview } from "./resources/SearchPreview.ts";
export { SearchTopRows } from "./resources/SearchTopRows.ts";
export { orderSearchHits } from "./searchRanking.ts";
export { $ownsProject } from "./security/$ownsProject.ts";
export { LoreOAuthScopes } from "./security/LoreOAuthScopes.ts";
export { LoreActivityPermissions } from "./security/LoreActivityPermissions.ts";
export { LoreViewerAllowlist } from "./security/LoreViewerAllowlist.ts";
export { LorePermissions } from "./security/LorePermissions.ts";
export { ProjectPermissions } from "./security/ProjectPermissions.ts";
export { ProjectRankPresets } from "./security/ProjectRankPresets.ts";
export { AssignedWorkRegistry } from "./services/AssignedWorkRegistry.ts";
export { BestEffort } from "./services/BestEffort.ts";
export { DefaultRankService } from "./services/DefaultRankService.ts";
export { ProjectReaderPermissions } from "./services/ProjectReaderPermissions.ts";
export { chunkList, collectKeysetPages } from "./chunkList.ts";
export {
  CommentService,
  type CommentSubject,
  type WithSignedBot,
} from "./services/CommentService.ts";
export {
  MentionNotifier,
  type MentionSubject,
} from "./services/MentionNotifier.ts";
export {
  MentionEvents,
  type MentionEventInput,
} from "./services/MentionEvents.ts";
export { MentionProjectDeletion } from "./services/MentionProjectDeletion.ts";
export { DashboardCardService } from "./services/DashboardCardService.ts";
export { ProjectDashboardBoardService } from "./services/ProjectDashboardBoardService.ts";
export { ProjectDashboardCardService } from "./services/ProjectDashboardCardService.ts";
export { ProjectDashboardPresets } from "./services/ProjectDashboardPresets.ts";
export { ProjectDashboardService } from "./services/ProjectDashboardService.ts";
export {
  DashboardMetricRegistry,
  type DashboardValuesListener,
} from "./services/DashboardMetricRegistry.ts";
export { DashboardReadShare } from "./services/DashboardReadShare.ts";
export { ProjectMomentumService } from "./services/ProjectMomentumService.ts";
export { UserDockService } from "./services/UserDockService.ts";
export { UserPreferenceService } from "./services/UserPreferenceService.ts";
export {
  type DashboardAttentionItem,
  type DashboardAttentionItems,
  type DashboardAttentionSource,
  DashboardAttentionRegistry,
} from "./services/DashboardAttentionRegistry.ts";
export {
  type ComputedDashboard,
  type DashboardComputeListener,
  type DashboardSlot,
  type DashboardSlotCandidate,
  type DashboardSlotDecision,
  DashboardSlotRegistry,
} from "./services/DashboardSlotRegistry.ts";
export type {
  DashboardMetricResolver,
  DashboardResolvable,
} from "./services/DashboardMetricResolver.ts";
export {
  DashboardScopeService,
  type ResolvedDashboardScope,
} from "./services/DashboardScopeService.ts";
export {
  type FileAccessReader,
  FileAccessRegistry,
  type FileAccessRule,
} from "./services/FileAccessRegistry.ts";
export {
  ExportBundle,
  type ExportFile,
  type ExportPart,
} from "./services/ExportBundle.ts";
export {
  type ExportPerson,
  type ExportReadRequest,
  type ExportSource,
  ExportSourceRegistry,
} from "./services/ExportSourceRegistry.ts";
export { ProjectExportService } from "./services/ProjectExportService.ts";
export { ProjectExportController } from "./controllers/ProjectExportController.ts";
export { ExportPages } from "./services/ExportPages.ts";
export {
  ExportFrontmatter,
  type ExportFrontmatterValue,
} from "./services/ExportFrontmatter.ts";
export { LoreAuditService } from "./services/LoreAuditService.ts";
export { auditActor, auditResource, auditScope } from "./auditHelpers.ts";
export { LoreAudits } from "./services/LoreAudits.ts";
export { ProjectCacheSync } from "./services/ProjectCacheSync.ts";
export { ProjectCountRegistry } from "./services/ProjectCountRegistry.ts";
export {
  type ProjectDeletionGuard,
  ProjectDeletionService,
} from "./services/ProjectDeletionService.ts";
export {
  type ProjectCapabilityGuard,
  ProjectCapabilityGuards,
} from "./services/ProjectCapabilityGuards.ts";
export {
  type ProjectCapabilityHook,
  ProjectCapabilityHooks,
} from "./services/ProjectCapabilityHooks.ts";
export {
  ActivityChannel,
  type ActivityChannelValue,
} from "./services/ActivityChannel.ts";
export {
  type ProjectErrorForward,
  ErrorForwardRegistry,
} from "./services/ErrorForwardRegistry.ts";
export {
  type ChannelRoom,
  type ChannelRoomProvider,
  ChannelRoomRegistry,
} from "./services/ChannelRoomRegistry.ts";
export {
  type CommitQuest,
  type CommitQuestReader,
  type CommitReferenceInput,
  type CommitLanding,
  type CommitLandingHandler,
  type CommitReferenceRecorder,
  type CommitReferenceResult,
  CommitReferenceRegistry,
} from "./services/CommitReferenceRegistry.ts";
export {
  type GitAnswers,
  GitBranchRegistry,
  type GitBranchPresenceReader,
  type GitBranchTips,
  type GitBranchTipsReader,
  type GitBranchUnmergedChecker,
  type GitUnmergedCommit,
} from "./services/GitBranchRegistry.ts";
export {
  type GitPushGuard,
  type GitPushGuardInput,
  GitPushGuardRegistry,
  type QuestFlowBranchTarget,
  batchBranchOf,
  parseQuestFlowBranch,
  questFlowBranchOf,
} from "./services/GitPushGuardRegistry.ts";
export {
  QuestTagRegistry,
  type QuestTagWriter,
} from "./services/QuestTagRegistry.ts";
export {
  type BuiltinPrompt,
  type PromptArgContext,
  type PromptArgItem,
  type PromptArgOptions,
  type PromptArgResolver,
  type PromptPage,
  PromptRegistry,
  type PromptRulesFolio,
  type PromptRulesReader,
  type PromptRunContext,
  type PromptRunPlan,
} from "./services/PromptRegistry.ts";
export {
  type ProjectEventListener,
  ProjectEventListeners,
} from "./services/ProjectEventListeners.ts";
export { AgentJobs } from "./services/AgentJobs.ts";
export type {
  AgentBuiltinRun,
  AgentBuiltinStarted,
  AgentJobRequest,
  AgentWriteRulesRequest,
  AgentJobRunner,
  AgentRunOption,
  AgentRunPick,
  AgentRunResolved,
} from "./services/AgentJobs.ts";
export { AgentJobSteps } from "./services/AgentJobSteps.ts";
export { UnfinishedJobCheck } from "./services/UnfinishedJobCheck.ts";
export type {
  AgentJobStepsJob,
  AgentJobStepsReader,
} from "./services/AgentJobSteps.ts";
export { AgentJobsUnavailableError } from "./errors/AgentJobsUnavailableError.ts";
export {
  AgentMemoryFolioPort,
  type AgentMemoryFolio,
  type AgentMemoryFolioStore,
} from "./services/AgentMemoryFolioPort.ts";
export {
  BotSignatures,
  type SignedBotLookup,
} from "./services/BotSignatures.ts";
export {
  ProjectBotDirectory,
  type ProjectBotRef,
  type ProjectBotSource,
} from "./services/ProjectBotDirectory.ts";
export {
  type BuiltinBotOverride,
  type BuiltinBotMemoryReader,
  type BuiltinBotOverrideReader,
  BuiltinBotRegistry,
  type BuiltinBotSettings,
} from "./services/BuiltinBotRegistry.ts";
export {
  QuestStatusPort,
  type QuestStatusReader,
} from "./services/QuestStatusPort.ts";
export {
  type ChatRoomAgentOption,
  type ChatRoomPoster,
  type ChatRoomPostReplyInput,
  type ChatRoomPostReplyResult,
  ChatRoomPosts,
} from "./services/ChatRoomPosts.ts";
export {
  ChatSkillDirectory,
  type ChatSkillReader,
  type ChatSkillSummary,
} from "./services/ChatSkillDirectory.ts";
export { HostJobs } from "./services/HostJobs.ts";
export {
  type JobCiRunTarget,
  type JobSessionHandler,
  type JobSessionPromptBridge,
  type JobSessionRef,
  type JobSessionResumeInput,
  JobSessions,
  type JobSessionStartInput,
} from "./services/JobSessions.ts";
export {
  type ChatCredentialSink,
  type ChatToolApprovalGate,
  type ChatToolApprovalGrant,
  type ChatToolCall,
  type EpicMembership,
  type OutsideText,
  type OutsideTextSource,
  JobKeyService,
} from "./services/JobKeyService.ts";
export type {
  AgentHostDirectory,
  AgentHostRef,
  HostJobInput,
  HostJobKeyIssuer,
  HostJobKeyScope,
  HostJobPromptRefresher,
  HostJobQueue,
  HostJobRequest,
  HostJobSummary,
  HostJobToRefresh,
  HostJobVisibilityGuard,
  HostJobWriteHold,
  HostJobVisibilityRef,
} from "./services/HostJobs.ts";
export type { HostJobTotals } from "./schemas/hostJobTotalsSchema.ts";
export {
  type LiveQuestInstance,
  type LiveQuestReader,
  type ProjectLiveness,
  type RecordedQuestCommits,
  LiveQuestRegistry,
} from "./services/LiveQuestRegistry.ts";
export { McpProjectScope } from "./services/McpProjectScope.ts";
export { RunKeyService } from "./services/RunKeyService.ts";
export { LegalPages } from "./services/LegalPages.ts";
export { ProjectLimits } from "./services/ProjectLimits.ts";
export {
  type ReportsGrain,
  ReportStatistics,
} from "./services/ReportStatistics.ts";
export { ReportsPages } from "./services/ReportsPages.ts";
export {
  type ReportsDayCount,
  type ReportsFold,
  type ReportsPeriod,
  ReportsPeriods,
  type ReportsRowDate,
} from "./services/ReportsPeriods.ts";
export { ReportsOverviewController } from "./controllers/ReportsOverviewController.ts";
export {
  ReportsOverviewRegistry,
  type ReportsOverviewSource,
  type ReportsOverviewPart,
} from "./services/ReportsOverviewRegistry.ts";
export { ProjectMergeController } from "./controllers/ProjectMergeController.ts";
export {
  ProjectMergeNumbers,
  type ProjectMergeNumbering,
} from "./services/ProjectMergeNumbers.ts";
export {
  type ProjectMergeChange,
  type ProjectMergeConflict,
  type ProjectMergeContext,
  type ProjectMergeJoin,
  type ProjectMergePlan,
  type ProjectMergeRenumber,
  type ProjectMergeSequence,
  ProjectMergeService,
  type ProjectMergeStep,
  type ProjectMergeStepPlan,
} from "./services/ProjectMergeService.ts";
export {
  MAX_REF_NUMBERS,
  parseRefNumbers,
  type RefRow,
} from "./parseRefNumbers.ts";
export { projectMergeWrite } from "./projectMergeWrite.ts";
export {
  ProjectMergeReferences,
  ProjectMergeRewriter,
} from "./services/ProjectMergeReferences.ts";
export {
  type ProjectMergeTable,
  ProjectMergeTables,
} from "./services/ProjectMergeTables.ts";
export { ProjectResourceMapper } from "./services/ProjectResourceMapper.ts";
export {
  ProjectRoster,
  type ProjectRosterEntry,
} from "./services/ProjectRoster.ts";
export { ProjectArchiveGuard } from "./services/ProjectArchiveGuard.ts";
export { ProjectSecurityService } from "./services/ProjectSecurityService.ts";
export { ResourceLinkService } from "./services/ResourceLinkService.ts";
export { ProjectAnalytics } from "./entities/projectAnalytics.ts";
export { ProjectAnalyticsController } from "./controllers/ProjectAnalyticsController.ts";
export { ProjectReportController } from "./controllers/ProjectReportController.ts";
export {
  type ProjectReportSection,
  ProjectReportRegistry,
} from "./services/ProjectReportRegistry.ts";

export {
  SourceRepository,
  type SourceEvent,
} from "./services/SourceRepository.ts";

export { ProjectChannelService } from "./services/ProjectChannelService.ts";
export { LoreDiscordNotificationChannel } from "./channels/LoreDiscordNotificationChannel.ts";
export { ProjectChannelController } from "./controllers/ProjectChannelController.ts";
export { CredentialSealService } from "./services/CredentialSealService.ts";

export {
  type ProjectEventBadge,
  type ProjectEventBadgeTone,
  ProjectEventCatalog,
  type ProjectEventDefinition,
  type ProjectEventFieldKind,
  type ProjectEventMessage,
  type ProjectEventResource,
} from "./services/ProjectEventCatalog.ts";
export {
  ProjectEvents,
  type ProjectEventInput,
} from "./services/ProjectEvents.ts";
export { ProjectEventJobs } from "./jobs/ProjectEventJobs.ts";
export { HourlyJobs } from "./jobs/HourlyJobs.ts";
export { HourlyChecks, type HourlyCheck } from "./services/HourlyChecks.ts";
export { ProjectEventDeliveryJobs } from "./jobs/ProjectEventDeliveryJobs.ts";
export { InboxFeedNotifications } from "./notifications/InboxFeedNotifications.ts";
export { ProjectEventDelivery } from "./services/ProjectEventDelivery.ts";
export { ProjectEventNotifications } from "./notifications/ProjectEventNotifications.ts";
export { PushUnreadCount } from "./notifications/PushUnreadCount.ts";
export { ProjectRecipients } from "./services/ProjectRecipients.ts";
export {
  type BranchJob,
  type BranchJobOutcome,
  BranchJobs,
} from "./services/BranchJobs.ts";
export {
  type CodeBranchOwner,
  type CodeContextDeployment,
  type CodeContextQuest,
  CodeContextRegistry,
  type CodeContextRelease,
  type CodeContextSource,
} from "./services/CodeContextRegistry.ts";
export {
  type BuiltTag,
  BuiltTagRegistry,
  type BuiltTagSource,
} from "./services/BuiltTagRegistry.ts";
export {
  ProjectThresholds,
  type ThresholdArmed,
} from "./services/ProjectThresholds.ts";
export { ProjectThresholdController } from "./controllers/ProjectThresholdController.ts";
export {
  type ProjectThreshold,
  projectThresholds,
} from "./entities/projectThresholds.ts";
export {
  type ProjectThresholdsBody,
  projectThresholdsSchema,
} from "./schemas/projectThresholdsSchema.ts";
export { SubscriptionService } from "./services/SubscriptionService.ts";
export { SubscriptionController } from "./controllers/SubscriptionController.ts";
export { ProjectEventController } from "./controllers/ProjectEventController.ts";
export { ProjectEventReader } from "./services/ProjectEventReader.ts";
export { ProjectEventCatalogService } from "./services/ProjectEventCatalogService.ts";
export {
  ProjectEventFilters,
  type ProjectEventFilterSource,
} from "./services/ProjectEventFilters.ts";
export {
  eventSubscriptions,
  type EventSubscription,
} from "./entities/eventSubscriptions.ts";
export { projectEvents, type ProjectEvent } from "./entities/projectEvents.ts";

// ---- hosts (#E166) ----
export { AccountController } from "./controllers/AccountController.ts";
export { AdminAccountController } from "./controllers/AdminAccountController.ts";
export { AdminReportController } from "./controllers/AdminReportController.ts";
export { ReportController } from "./controllers/ReportController.ts";
export { UserBlockController } from "./controllers/UserBlockController.ts";
export { UserBlockService } from "./services/UserBlockService.ts";
export { ContentFilter } from "./services/ContentFilter.ts";
export { ReportService } from "./services/ReportService.ts";
export {
  type ReportedContent,
  type ReportSubject,
  ReportSubjects,
} from "./services/ReportSubjects.ts";
export { AccountQuotaService } from "./services/AccountQuotaService.ts";
export { AccountCreditService } from "./services/AccountCreditService.ts";
export { AccountCreditEvents } from "./services/AccountCreditEvents.ts";
export { AccountService } from "./services/AccountService.ts";
export { AccountHomeGuards } from "./services/AccountHomeGuards.ts";
export { AccountProjectDeletion } from "./services/AccountProjectDeletion.ts";
export {
  type AccountProvider,
  AccountProviderRegistry,
  type AccountVerification,
  type AccountVerifyInput,
} from "./services/AccountProviderRegistry.ts";
export {
  type AccountReference,
  type AccountReferenceReader,
  type AccountRevokedHook,
  type AccountUnlentHook,
  AccountUsageRegistry,
} from "./services/AccountUsageRegistry.ts";
export { MemberFeedSocketController } from "./controllers/MemberFeedSocketController.ts";
export { MemberFeed } from "./services/MemberFeed.ts";
export { ProjectAudience } from "./services/ProjectAudience.ts";
export { MemberFeedHandlers } from "./services/MemberFeedHandlers.ts";
export { AgentAccountService } from "./services/AgentAccountService.ts";
export { AgentAccountBackfill } from "./services/AgentAccountBackfill.ts";
export { AgentAccountProviders } from "./services/AgentAccountProviders.ts";
export { AnthropicKeyProbe } from "./services/AnthropicKeyProbe.ts";
export { CopilotQuotaProbe } from "./services/CopilotQuotaProbe.ts";
export { AccountQuotaJobs } from "./jobs/AccountQuotaJobs.ts";
export { AgentAccountBackfillJobs } from "./jobs/AgentAccountBackfillJobs.ts";
export { AccountProjectEvents } from "./services/AccountProjectEvents.ts";
export { MachineAlertJobs } from "./jobs/MachineAlertJobs.ts";
export { MachineUpgradeJobs } from "./jobs/MachineUpgradeJobs.ts";
export { MachineAlerts } from "./services/MachineAlerts.ts";
export { MachineAuth } from "./services/MachineAuth.ts";
export { MachineProjectEvents } from "./services/MachineProjectEvents.ts";
export { MachineCommandService } from "./services/MachineCommandService.ts";
export { MachineReadAccess } from "./services/MachineReadAccess.ts";
export { MachineCommandTransport } from "./services/MachineCommandTransport.ts";
export { MachineMetrics } from "./services/MachineMetrics.ts";
export { MachineGaugeSeries } from "./services/MachineGaugeSeries.ts";
export { MachineService } from "./services/MachineService.ts";
export { MachineAutoUpgrade } from "./services/MachineAutoUpgrade.ts";
export { MachineConsoleService } from "./services/MachineConsoleService.ts";
export { MachineUsageRegistry } from "./services/MachineUsageRegistry.ts";
export { MachineSocketController } from "./controllers/MachineSocketController.ts";
export {
  AdminMachineController,
  ProjectMachineController,
} from "./controllers/ProjectMachineController.ts";
export { MachineTokenService } from "./services/MachineTokenService.ts";
export { $machineAuth } from "./security/$machineAuth.ts";
export {
  Lander,
  type LandingRun,
  type LanderOutcome,
  type LandNowOutcome,
  type QuestFlowBranchPlanState,
  type LanderArmOptions,
  type QuestFlowDiscoverOptions,
  type QuestFlowLandingBranch,
} from "./services/Lander.ts";
export {
  ForgePushWebhookService,
  type PushChange,
  type WorkflowRunChange,
} from "./services/ForgePushWebhookService.ts";
export { HostsMetric } from "./services/HostsMetric.ts";
export { HostStatsMetric } from "./services/HostStatsMetric.ts";
export { HostUnitsMetric } from "./services/HostUnitsMetric.ts";
export { HostJobController } from "./controllers/HostJobController.ts";
export { JobCiRunController } from "./controllers/JobCiRunController.ts";
export {
  type JobCiRunQuery,
  JobCiRunRegistry,
  type JobCiRunSource,
  type JobCiStepLogQuery,
} from "./services/JobCiRunRegistry.ts";
export { HostJobLogService } from "./services/HostJobLogService.ts";
export { HostJobPokeService } from "./services/HostJobPokeService.ts";
export {
  type HostJobEndOutcome,
  HostJobQueueService,
} from "./services/HostJobQueueService.ts";
export {
  HostJobService,
  type HostLogJob,
  type MachineRunners,
} from "./services/HostJobService.ts";
export { HostJobSpecService } from "./services/HostJobSpecService.ts";
export { HostJobStateService } from "./services/HostJobStateService.ts";
export { HostJobJobs } from "./jobs/HostJobJobs.ts";
export { BayRegistry } from "./services/BayRegistry.ts";
export { BayReleaseTarget } from "./services/BayReleaseTarget.ts";
export { CoreBuckets } from "./services/CoreBuckets.ts";
export { AgentHostController } from "./controllers/AgentHostController.ts";
export { AgentHostService } from "./services/AgentHostService.ts";
export {
  type HostJobFit,
  HostJobPlacement,
  type PlacementHost,
  type PlacementJob,
} from "./services/HostJobPlacement.ts";
export {
  type AgentHostPreview,
  type AgentHostPreviewAsk,
  AgentHostPlacementPreview,
} from "./services/AgentHostPlacementPreview.ts";

// ---- Quality (#Q3070), core's since #Q4217 ----
export { BuildReportController } from "./controllers/BuildReportController.ts";
export { BuildReportsController } from "./controllers/BuildReportsController.ts";
export { BuildReportJobs } from "./jobs/BuildReportJobs.ts";
export { BuildReportService } from "./services/BuildReportService.ts";
export { QualityController } from "./controllers/QualityController.ts";
export { QualityReportsController } from "./controllers/QualityReportsController.ts";
export { QualityJobs } from "./jobs/QualityJobs.ts";
export { CoverageThreshold } from "./services/CoverageThreshold.ts";
export { QualityService } from "./services/QualityService.ts";
export {
  ReplyMarkdownHtml,
  type ReplyMarkdownHtmlOptions,
} from "./notifications/ReplyMarkdownHtml.ts";
export {
  LoreEmail,
  type LoreEmailRenderContext,
} from "./notifications/email/LoreEmail.ts";
export {
  LoreEmailBadge,
  type LoreEmailBadgeProps,
} from "./notifications/email/LoreEmailBadge.tsx";
export {
  LoreEmailButton,
  type LoreEmailButtonProps,
} from "./notifications/email/LoreEmailButton.tsx";
export {
  LoreEmailCallout,
  type LoreEmailCalloutProps,
} from "./notifications/email/LoreEmailCallout.tsx";
export {
  LoreEmailHeading,
  type LoreEmailHeadingProps,
} from "./notifications/email/LoreEmailHeading.tsx";
export {
  LoreEmailLayout,
  type LoreEmailLayoutProps,
} from "./notifications/email/LoreEmailLayout.tsx";
export {
  LoreEmailMeta,
  type LoreEmailMetaLink,
  type LoreEmailMetaProps,
} from "./notifications/email/LoreEmailMeta.tsx";
export {
  LoreEmailText,
  type LoreEmailTextProps,
} from "./notifications/email/LoreEmailText.tsx";
export {
  LORE_EMAIL_COLORS,
  LORE_EMAIL_FONTS,
  LORE_EMAIL_STYLESHEET,
  type LoreEmailTone,
} from "./notifications/email/loreEmailTheme.ts";
