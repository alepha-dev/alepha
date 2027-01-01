import { AccountDialog, accountDialogOptionsAtom } from "@alepha/ui/account";
import { NotificationChime } from "@alepha/ui/shell";
import { $module } from "alepha";
import { AlephaCrypto } from "alepha/crypto";
import { AlephaReactAuth } from "alepha/react/auth";
import { I18nProvider } from "alepha/react/i18n";
import { AlephaReactUi } from "alepha/react/ui";
import { AlephaWebSocket } from "alepha/websocket";
import { createElement } from "react";

import { CoreDashboardMetrics } from "../api/schemas/CoreDashboardMetrics.ts";
import { MemberFeedChannels } from "../api/schemas/MemberFeedChannels.ts";
import { QualityDashboardMetrics } from "../api/schemas/QualityDashboardMetrics.ts";
import { QualityNumericCatalog } from "../api/schemas/QualityNumericCatalog.ts";
import { currentProjectAtom } from "./app/atoms/currentProjectAtom.ts";
import { currentProjectMemberAtom } from "./app/atoms/currentProjectMemberAtom.ts";
import { reportsValuesAtom } from "./app/atoms/reportsValuesAtom.ts";
import { userProjectsAtom } from "./app/atoms/userProjectsAtom.ts";
import { BuildReportRouter } from "./app/BuildReportRouter.ts";
import AccountDeleteWarning from "./app/components/account/AccountDeleteWarning.tsx";
import { LoreAccountSections } from "./app/components/account/LoreAccountSections.ts";
import MemberFeedConnection from "./app/components/MemberFeedConnection.tsx";
import MemberThemesLoader from "./app/components/MemberThemesLoader.tsx";
import { SpeechRecognitionProvider } from "./app/components/shared/chat-input/SpeechRecognitionProvider.ts";
import { ElementReferenceBatcher } from "./app/components/shared/element/ElementReferenceBatcher.ts";
import UserCardBlockAction from "./app/components/shared/UserCardBlockAction.tsx";
import { CoreRouter } from "./app/CoreRouter.ts";
import { CoreWebBoot } from "./app/CoreWebBoot.ts";
import { HostRouter } from "./app/HostRouter.ts";
import { ProjectRouter } from "./app/ProjectRouter.ts";
import { QualityRouter } from "./app/QualityRouter.ts";
import { AccountProviderUiRegistry } from "./app/registries/AccountProviderUiRegistry.ts";
import { AgentTextRunSlot } from "./app/registries/AgentTextRunSlot.ts";
import { AssistantSuggestionRegistry } from "./app/registries/AssistantSuggestionRegistry.ts";
import { BotConsent } from "./app/registries/BotConsent.ts";
import { CapabilityRowRegistry } from "./app/registries/CapabilityRowRegistry.ts";
import { CardBlockViewRegistry } from "./app/registries/CardBlockViewRegistry.ts";
import { ComposerTrayRegistry } from "./app/registries/ComposerTrayRegistry.ts";
import { JobChildCardRegistry } from "./app/registries/JobChildCardRegistry.ts";
import { PinnedPromptsSlot } from "./app/registries/PinnedPromptsSlot.ts";
import { ProjectStatusBarRegistry } from "./app/registries/ProjectStatusBarRegistry.ts";
import { ResourceRailRegistry } from "./app/registries/ResourceRailRegistry.ts";
import { ShellExtensionRegistry } from "./app/registries/ShellExtensionRegistry.ts";
import { SignedOutScreenSlot } from "./app/registries/SignedOutScreenSlot.ts";
import { SpotlightSourceRegistry } from "./app/registries/SpotlightSourceRegistry.ts";
import { UserCardActionRegistry } from "./app/registries/UserCardActionRegistry.ts";
import { BrowserDownload } from "./app/services/BrowserDownload.ts";
import { I18n } from "./app/services/I18n.ts";
import { MemberFeedHub } from "./app/services/MemberFeedHub.ts";
import { MemberThemes } from "./app/services/MemberThemes.ts";
import { NotificationSoundPreference } from "./app/services/NotificationSoundPreference.ts";
import { ProjectIconColor } from "./app/services/ProjectIconColor.ts";
import { PublicUrl } from "./app/services/PublicUrl.ts";
import { StackTraceParser } from "./app/services/StackTraceParser.ts";
import { ThemesProvider } from "./app/services/ThemesProvider.ts";
import { BuildReportShell } from "./app/shell/BuildReportShell.ts";
import { MachineShell } from "./app/shell/MachineShell.ts";
import { QualityShell } from "./app/shell/QualityShell.ts";
import type coreEn from "./locales/en.ts";

/**
 * The browser-safe half of `@lore/core`, the glue: projects, capabilities, ranks and permissions, notifications, audits, the resource registry and its link graph, search, the dashboard, reports, agent prompts and the web shell: its pages, atoms and
 * dictionaries.
 *
 * Registered by BOTH entries, `main.server.ts` and `main.browser.ts`: the
 * server renders and the browser hydrates from the same page registry, so a
 * page known to one side only renders on the server and 404s after hydration.
 *
 * It imports another package's `./api` or `./mcp` as `import type` only:
 * a runtime import would bundle that package's server into the browser.
 *
 * @module
 */
export const LoreCoreWeb = $module({
  name: "lore.core.web",
  // `AlephaReactAuth` explicitly: the sign-in, register and verification
  // pages need `ReactAuth`, and nothing on the page tree injects it any more
  // (the old `AppRouter` held an unused field that registered it, #E75).
  // The socket client too: the shell holds the member's live feed (#Q4759).
  imports: [AlephaReactUi, AlephaCrypto, AlephaReactAuth, AlephaWebSocket],
  atoms: [
    currentProjectAtom,
    currentProjectMemberAtom,
    reportsValuesAtom,
    userProjectsAtom,
  ],
  register(alepha) {
    // Injected here rather than listed in `services`: a listed service is
    // tagged with this module, and injecting it anywhere then registers the
    // whole module, router included. This module's barrel is what every
    // component imports from, so a spec rendering one `AccountRouter` page,
    // or reading the dictionaries, would boot Lore's whole page tree.
    alepha.inject(I18n);
    // Core's own dashboard metric descriptors (#Q2656), as each module's are.
    alepha.inject(CoreDashboardMetrics);
    alepha.inject(ThemesProvider);
    // Read by the Errors page's stack viewer (#Q4186), before the lock.
    alepha.inject(StackTraceParser);
    // Read by `Layout` and `HeaderActions` on every page, so it exists before
    // the container locks whether or not the app registers anything on it.
    alepha.inject(ShellExtensionRegistry);
    // Block and unblock (#Q6166), under what a feature registers.
    alepha.inject(UserCardActionRegistry).register({
      key: "block",
      order: 90,
      component: UserCardBlockAction,
    });
    // A project export's file, handed to the browser (#E198), before the
    // lock: it is resolved when a download starts.
    alepha.inject(BrowserDownload);
    alepha.inject(ProjectIconColor);
    alepha.inject(PublicUrl);
    // A member's live feed (#Q4759): one socket per signed-in tab, at the
    // layout's root whatever the page, which every package listens to.
    alepha.with(MemberFeedChannels);
    alepha.with(MemberFeedHub);
    alepha.inject(ShellExtensionRegistry).registerOverlay({
      key: "member-feed",
      component: MemberFeedConnection,
    });
    // A member's custom themes (#E269), read at the layout's root too.
    alepha.inject(MemberThemes);
    alepha.inject(ShellExtensionRegistry).registerOverlay({
      key: "member-themes",
      component: MemberThemesLoader,
    });
    // The notification chime (#Q5651), shared by core's sound switch and
    // chat's listener: `@alepha/ui` has no module, so it is registered
    // here, before the container locks, with this browser's switch.
    alepha.with(NotificationChime);
    alepha.inject(NotificationSoundPreference);
    // Filled by every module's shell at boot, read by the app's assistant.
    alepha.inject(AssistantSuggestionRegistry);
    // Read by the quest rail on every quest page (#E154), whether or not a
    // module registers a row on it.
    alepha.inject(ResourceRailRegistry);
    // Coalesces concurrent `LoreViewer` ref lookups before the container locks
    // (#Q5625).
    alepha.inject(ElementReferenceBatcher);
    // Read by General > Capabilities (#Q4184), whether or not a module
    // registers a row on it.
    alepha.inject(CapabilityRowRegistry);
    // Read by every card block (#Q5927), whether or not the app draws one.
    alepha.inject(CardBlockViewRegistry);
    alepha.inject(AccountProviderUiRegistry);
    // Core's web slots for Prompts (#E175), read by Plan's and Ship's pages
    // and the spotlight whether or not `@lore/prompts` fills them.
    alepha.inject(PinnedPromptsSlot);
    // Read by the home and sign-in pages, filled by the mobile app (#Q5947).
    alepha.inject(SignedOutScreenSlot);
    // Asked before a message goes to a bot, replaced by the mobile app.
    alepha.inject(BotConsent);
    alepha.inject(SpotlightSourceRegistry);
    // A machine alerts' Run on an Agent host (#Q5854).
    alepha.inject(AgentTextRunSlot);
    // Project status bar segments contributed by feature modules
    // (`@lore/plan` active release, `@lore/ship` app health, #Q5518).
    alepha.inject(ProjectStatusBarRegistry);
    // Inline child cards rendered inside `Job` Agent Sessions (e.g. `@lore/build`
    // commit cards, #E236, #Q5599).
    alepha.inject(JobChildCardRegistry);
    // Pending input docked above a conversation's composer (#Q5880).
    alepha.inject(ComposerTrayRegistry);
    // Core's boot work (the 401 redirect, the global head, the reports tab
    // and services), apart from its pages so the router holds pages only
    // (#Q3400).
    alepha.inject(CoreWebBoot);
    // Routers with `alepha.with`, not `alepha.inject`: it is the same
    // registration today, and it returns nothing the caller reads, so a
    // build list can declare a pure router without creating it (#Q3417).
    alepha.with(CoreRouter);
    // The machine console and Settings > Hosts (#E205).
    alepha.with(HostRouter);
    // The console's crumb and the delete blocker, not pages.
    alepha.inject(MachineShell);
    // Quality, a part of Reports since Build went (#Q4217): its tab, its
    // settings page and its tiles.
    alepha.with(QualityRouter);
    alepha.inject(QualityShell);
    alepha.with(BuildReportRouter);
    alepha.inject(BuildReportShell);
    alepha.inject(QualityDashboardMetrics);
    alepha.inject(QualityNumericCatalog);
    // The account dialog and Lore's sections of it (#E140): no route, the
    // dialog is drawn by the layout's `DialogProvider`.
    alepha.with(AccountDialog);
    alepha.with(LoreAccountSections);
    // Dictation for every chat input (#Q5088), substituted by a spec.
    alepha.with(SpeechRecognitionProvider);

    // Lore's `quests.createdBy` cascades, so deleting an account also deletes
    // every quest it authored, including inside other people's projects. The
    // framework cannot know that; this fills the dialog's warning slot so the
    // consequences are stated before the click rather than discovered after
    // it, each module's line registered on `AccountDeletionRegistry`.
    alepha.store.set(accountDialogOptionsAtom, {
      pages: {
        security: { deleteWarning: createElement(AccountDeleteWarning) },
      },
    });

    // Dogfood locale-prefix routing: French gets `/fr/...` URLs, English (the
    // default) stays unprefixed. Source of truth is the URL, with hreflang
    // alternates emitted for SEO.
    alepha.inject(I18nProvider).options.routing = "prefix";
  },
});

// ---- re-exports, generated by the extraction (#E75) ----

export { $pageProject, $pageProjectSettings } from "./app/$pageProject.ts";
export { CoreRouter } from "./app/CoreRouter.ts";
export { HostRouter } from "./app/HostRouter.ts";
export { MachineShell } from "./app/shell/MachineShell.ts";
export { default as OptionLetter } from "./app/components/shared/OptionLetter.tsx";
export { default as RecommendedTag } from "./app/components/shared/RecommendedTag.tsx";
export { default as MachineModuleBadge } from "./app/components/machine/MachineModuleBadge.tsx";
export { BuildReportRouter } from "./app/BuildReportRouter.ts";
export { QualityRouter } from "./app/QualityRouter.ts";
export { BuildReportShell } from "./app/shell/BuildReportShell.ts";
export { QualityShell } from "./app/shell/QualityShell.ts";
export { BotConsent } from "./app/registries/BotConsent.ts";
export { projectCreateMenuAtom } from "./app/atoms/projectCreateMenuAtom.ts";
export { projectCreateOpenAtom } from "./app/atoms/projectCreateOpenAtom.ts";
export {
  type SignedOutScreenProps,
  SignedOutScreenSlot,
} from "./app/registries/SignedOutScreenSlot.ts";
export { LoreSpriteRenderer } from "./app/components/shared/LoreSpriteRenderer.ts";
export { currentProjectAtom } from "./app/atoms/currentProjectAtom.ts";
export { assistantAskAtom } from "./app/atoms/assistantAskAtom.ts";
export { notificationSoundAtom } from "./app/atoms/notificationSoundAtom.ts";
export { NotificationSoundPreference } from "./app/services/NotificationSoundPreference.ts";
export { useNotificationSound } from "./app/hooks/useNotificationSound.ts";
export { isPlainLeftClick } from "./app/helpers/isPlainLeftClick.ts";
export { spotlightOpenAtom } from "./app/atoms/spotlightOpenAtom.ts";
export { currentProjectMemberAtom } from "./app/atoms/currentProjectMemberAtom.ts";
export {
  type ProjectNavEntry,
  projectNavAtom,
} from "./app/atoms/projectNavAtom.ts";
export { userProjectsAtom } from "./app/atoms/userProjectsAtom.ts";
export { useUserProjects } from "./app/components/account/useUserProjects.ts";
export { LoreAccountSections } from "./app/components/account/LoreAccountSections.ts";
export { isOAuthReturnTarget } from "./app/components/auth/oauthReturnTarget.ts";
export { type DashboardScopeApp } from "./app/components/dashboard/DashboardScopeStep.tsx";
export {
  eligibleApps,
  eligibleProjects,
  metricUnavailableKey,
} from "./app/components/dashboard/dashboardEligibility.ts";
export { dashboardFilterFields } from "./app/components/dashboard/dashboardFilterFields.ts";
export { formatUptime } from "./app/components/machine/formatUptime.ts";
export {
  default as ReplicaBadges,
  type ReplicaHealth,
} from "./app/components/machine/ReplicaBadges.tsx";
export { default as ProjectPageSkeleton } from "./app/components/project/ProjectPageSkeleton.tsx";
export { default as ProjectAiContextPublisher } from "./app/components/project/ProjectAiContextPublisher.tsx";
export { useProjectAiContext } from "./app/components/project/useProjectAiContext.ts";
export { DOCK_STATUS_KEY } from "./app/components/project/useDockStatus.ts";
export { DOCK_UNREAD_KEY } from "./app/components/project/useDockUnread.ts";
export { useMemberFeed } from "./app/components/shared/useMemberFeed.ts";
export { MemberFeedHub } from "./app/services/MemberFeedHub.ts";
export { default as ProjectViewNavPublisher } from "./app/components/project/ProjectViewNavPublisher.tsx";
export {
  CORE_NAV,
  NAV_BANDS,
  type ProjectShellContext,
} from "./app/components/project/capabilityNav.ts";
export {
  ROUTES_APP,
  ROUTES_SETTINGS,
  ROUTES_STACK,
  ROUTES_FULL_WIDTH,
  SECTION_HREF_ROUTES,
  SECTION_LABEL_KEYS,
  SECTION_TRAILS,
  type SectionTrailStep,
} from "./app/components/project/projectViewRoutes.ts";
export {
  type AgentChoice,
  agentChoiceText,
  orderAgentChoices,
  rememberAgentChoice,
} from "./app/helpers/agentChoice.ts";
export {
  default as PinnedPromptsButton,
  type PinnedPromptsButtonProps,
} from "./app/components/project/prompts/pins/PinnedPromptsButton.tsx";
export {
  type PinnedPromptItem,
  pinnedPromptItemSchema,
} from "./app/components/project/prompts/pins/pinnedPromptItemSchema.ts";
export {
  type UsePinnedPromptsOptions,
  usePinnedPrompts,
} from "./app/components/project/prompts/pins/usePinnedPrompts.ts";
export {
  type PinnedPromptRun,
  type PinnedPrompts,
  type PinnedPromptsFiller,
  PinnedPromptsSlot,
} from "./app/registries/PinnedPromptsSlot.ts";
export {
  type AgentTextRunDialogProps,
  type AgentTextRunFiller,
  AgentTextRunSlot,
} from "./app/registries/AgentTextRunSlot.ts";
export {
  type SpotlightActionRow,
  type SpotlightSource,
  type SpotlightSourceContext,
  type SpotlightSourceGroup,
  SpotlightSourceRegistry,
} from "./app/registries/SpotlightSourceRegistry.ts";
export {
  default as ReportsBarChart,
  type ReportsChartSeries,
} from "./app/components/project/reports/kit/ReportsBarChart.client.tsx";
export { default as ReportsEmpty } from "./app/components/project/reports/kit/ReportsEmpty.tsx";
export { default as ReportsFigureTile } from "./app/components/project/reports/kit/ReportsFigureTile.tsx";
export {
  type ReportsDelta,
  ReportsFormat,
} from "./app/components/project/reports/kit/ReportsFormat.ts";
export { default as ReportsGrid } from "./app/components/project/reports/kit/ReportsGrid.tsx";
export { default as ReportsLineChart } from "./app/components/project/reports/kit/ReportsLineChart.client.tsx";
export {
  default as ReportsRanking,
  type ReportsRankingRow,
} from "./app/components/project/reports/kit/ReportsRanking.tsx";
export {
  type ReportsRow,
  default as ReportsRows,
} from "./app/components/project/reports/kit/ReportsRows.tsx";
export {
  type ReportsSeries,
  default as ReportsSeriesTile,
} from "./app/components/project/reports/kit/ReportsSeriesTile.tsx";
export { default as ReportsSwitch } from "./app/components/project/reports/kit/ReportsSwitch.tsx";
export {
  default as ReportsTable,
  type ReportsTableRow,
} from "./app/components/project/reports/kit/ReportsTable.tsx";
export {
  type ReportsLegendEntry,
  default as ReportsTile,
} from "./app/components/project/reports/kit/ReportsTile.tsx";
export {
  type ReportsLink,
  useReportsAnchor,
} from "./app/components/project/reports/kit/useReportsAnchor.ts";
export { useReportsPick } from "./app/components/project/reports/kit/useReportsPick.ts";
export { useReportsValues } from "./app/components/project/reports/kit/useReportsValues.ts";
export { useReportsFormat } from "./app/components/project/reports/kit/useReportsFormat.ts";
export { ReportsCsv, type ReportsCsvRow } from "./app/services/ReportsCsv.ts";
export { default as ProjectSettingsCapabilitySection } from "./app/components/project/settings/ProjectSettingsCapabilitySection.tsx";
export { default as ProjectSettingsThreshold } from "./app/components/project/settings/ProjectSettingsThreshold.tsx";
// Lore's one chat input (#Q5088): Request Feedback, the project rooms and
// the assistant, with dictation, mentions and `/` commands.
export {
  default as ChatInput,
  type ChatInputCommand,
  type ChatInputDictation,
  type ChatInputMention,
  type ChatInputProps,
  type ChatInputReference,
  type ChatInputTestIds,
} from "./app/components/shared/chat-input/ChatInput.tsx";
export { useChatInputDictation } from "./app/components/shared/chat-input/useChatInputDictation.ts";
export {
  appendDictationText,
  type UseVoiceDictationOptions,
  type UseVoiceDictationResult,
  useVoiceDictation,
} from "./app/components/shared/chat-input/useVoiceDictation.ts";
export {
  type SpeechRecognitionErrorEvent,
  type SpeechRecognitionInstance,
  SpeechRecognitionProvider,
  type SpeechRecognitionResultEvent,
  type VoiceDictationErrorCode,
} from "./app/components/shared/chat-input/SpeechRecognitionProvider.ts";
export {
  default as DiscussionAttachments,
  type DiscussionAttachment,
} from "./app/components/shared/DiscussionAttachments.tsx";
export { default as CollapsibleBlock } from "./app/components/shared/CollapsibleBlock.tsx";
export { default as CommitLink } from "./app/components/shared/CommitLink.tsx";
export { default as StackTraceViewer } from "./app/components/shared/StackTraceViewer.tsx";
export { default as UserCardBlockAction } from "./app/components/shared/UserCardBlockAction.tsx";
export {
  type BlockedUsers,
  useBlockedUsers,
} from "./app/hooks/useBlockedUsers.ts";
export {
  default as ReportButton,
  type ReportButtonProps,
} from "./app/components/shared/report/ReportButton.tsx";
// The comment card and the composer every thread draws (#E185): a quest's,
// a feedback item's, an error's.
export {
  default as DiscussionComment,
  type DiscussionCommentProps,
} from "./app/components/shared/discussion/DiscussionComment.tsx";
export {
  default as DiscussionComposer,
  type DiscussionComposerProps,
} from "./app/components/shared/discussion/DiscussionComposer.tsx";
// What a comment's body means beyond markdown: `#Q12` and `@member`, and
// the stretches neither is expanded in. Read by the api too.
export {
  type CommentReferenceOptions,
  expandCommentReferences,
  outsideProtected,
  protectedSegments,
} from "../schemas/commentReferences.ts";
// What `StackTraceViewer` injects at render: a spec mounting it outside
// `LoreCoreWeb` injects this before `start()`.
export { StackTraceParser } from "./app/services/StackTraceParser.ts";
// The dashboard's chart tile, for a page that draws one series the same way
// (an error's thirty days, #E185).
export { default as DashboardTileChart } from "./app/components/dashboard/tiles/DashboardTileChart.tsx";
export { OutboundLink } from "./app/components/shared/OutboundLink.tsx";
export { ProjectIcon } from "./app/components/shared/ProjectIcon.tsx";
export {
  projectInitials,
  projectMonogramColor,
} from "./app/components/shared/projectMonogram.ts";
export { default as RedirectPage } from "./app/components/shared/RedirectPage.tsx";
export { default as ToolbarSpinner } from "./app/components/shared/ToolbarSpinner.tsx";
export {
  type BulkOutcome,
  settleBulk,
} from "./app/components/shared/bulkOutcome.ts";
export {
  default as InlineTypedReferences,
  type InlineTypedReferencesProps,
} from "./app/components/shared/element/InlineTypedReferences.tsx";
export { default as LoreEditor } from "./app/components/shared/element/LoreEditor.tsx";
export { default as LoreViewer } from "./app/components/shared/element/LoreViewer.tsx";
export {
  default as ReferenceRows,
  type ReferenceItem,
  type ReferenceRowsProps,
} from "./app/components/shared/element/ReferenceRows.tsx";
export { default as WikiLinkHoverProvider } from "./app/components/shared/element/WikiLinkHoverProvider.tsx";
export { default as WikiLinkPreviewState } from "./app/components/shared/element/WikiLinkPreviewState.tsx";
export type { ElementRef } from "./app/components/shared/element/elementRef.ts";
export { splitMarkdownCode } from "../schemas/markdownCodeSegments.ts";
export { referencedIds } from "./app/components/shared/element/referencedIds.ts";
export {
  rewriteWikiLinks,
  type WikiLinkLabel,
} from "./app/components/shared/element/rewriteWikiLinks.ts";
export {
  formatReference,
  isReferenceKind,
  parseTypedReference,
  type ReferenceKind,
} from "../schemas/typedReference.ts";
export { useElementLinks } from "./app/components/shared/element/useElementLinks.ts";
export { useKindReferences } from "./app/components/shared/element/useKindReferences.ts";
export { useLoreEditorControl } from "./app/components/shared/element/useLoreEditorControl.ts";
export {
  type AttachmentRef,
  BROKEN_HREF_PREFIX,
  PENDING_HREF_PREFIX,
  type ElementReference,
  type WikiLinkResolver,
  createWikiLinkResolver,
  formatAttachmentBytes,
} from "./app/components/shared/element/wikiLinkResolver.ts";
export { default as PageHeader } from "./app/components/shared/header/PageHeader.tsx";
export { lazyPart } from "./app/components/shared/lazyPart.tsx";
export {
  default as MarkdownEditor,
  preloadMarkdownEditor,
} from "./app/components/shared/markdown-editor/MarkdownEditor.tsx";
export {
  type MarkdownCommandId,
  type MarkdownEditorControls,
  type MarkdownEditorMode,
  MarkdownModeToggle,
  markdownCommands,
  type SlashMenuItem,
} from "@alepha/ui/markdown-editor";
export { matchProjectNav } from "./app/components/shared/spotlight/matchProjectNav.ts";
export { useBulkReport } from "./app/components/shared/useBulkReport.ts";
export {
  AgentAvatar,
  type AgentAvatarProps,
} from "./app/components/shared/AgentAvatar.tsx";
export {
  AgentQuotaBar,
  type AgentQuotaBarProps,
} from "./app/components/shared/AgentQuotaBar.tsx";
export {
  default as AgentJobStepper,
  type AgentJobStepperProps,
} from "./app/components/shared/AgentJobStepper.tsx";
export {
  InspectorSection,
  type InspectorSectionProps,
} from "./app/components/shared/InspectorSection.tsx";
export {
  default as LoreEmptyState,
  type LoreEmptyStateProps,
} from "./app/components/shared/LoreEmptyState.tsx";
export {
  default as LoreLens,
  type LoreLensProps,
} from "./app/components/shared/LoreLens.tsx";
export {
  default as LoreLogo,
  type LoreLogoProps,
} from "./app/components/shared/LoreLogo.tsx";
export {
  default as LoreLogoAnimated,
  type LoreLogoAnimatedProps,
} from "./app/components/shared/LoreLogoAnimated.tsx";
export type { LoreSpriteMood } from "./app/components/shared/LoreSpriteMoods.ts";
export {
  default as BotAvatar,
  type BotAvatarProps,
} from "./app/components/shared/BotAvatar.tsx";
export {
  default as BotSprite,
  type BotSpriteProps,
} from "./app/components/shared/BotSprite.tsx";
export {
  BotAuthorCard,
  type BotAuthorCardProps,
} from "./app/components/shared/BotAuthorCard.tsx";
export {
  ProjectAuthor,
  type ProjectAuthorProps,
} from "./app/components/shared/ProjectAuthor.tsx";
export {
  ProjectUserCard,
  type ProjectUserCardProps,
} from "./app/components/shared/ProjectUserCard.tsx";
export {
  ProjectUserChip,
  type ProjectUserChipProps,
} from "./app/components/shared/ProjectUserChip.tsx";
export {
  type ProjectUser,
  useProjectUsers,
} from "./app/components/shared/useProjectUsers.ts";
export { UserPreferenceChanges } from "../api/schemas/UserPreferenceChanges.ts";
export {
  createUserPreferenceStorage,
  legacyTableState,
  type UserPreferenceStorage,
  useUserPreferenceStorage,
} from "./app/components/shared/useUserPreferenceStorage.ts";
export { usePageCrumb } from "./app/components/shared/usePageCrumb.ts";
export { pageCrumbAtom } from "./app/atoms/pageCrumbAtom.ts";
export { jobCiRunsAtom } from "./app/atoms/jobCiRunsAtom.ts";
export { jobLiveAtom } from "./app/atoms/jobLiveAtom.ts";
export { JobCiMatch } from "./app/components/project/jobs/ci/JobCiMatch.ts";
export { default as JobCiProgress } from "./app/components/project/jobs/ci/JobCiProgress.tsx";
export { default as JobCiStatus } from "./app/components/project/jobs/ci/JobCiStatus.tsx";
export { useJobCiRuns } from "./app/components/project/jobs/ci/useJobCiRuns.ts";
export { pageStatusAtom } from "./app/atoms/pageStatusAtom.ts";
export { type JobLiveReader, useJobLive } from "./app/hooks/useJobLive.ts";
export { useElapsed } from "./app/hooks/useElapsed.ts";
export { default as JobRunMark } from "./app/components/shared/live/JobRunMark.tsx";
export { default as LiveElapsed } from "./app/components/shared/live/LiveElapsed.tsx";
export { default as LiveRing } from "./app/components/shared/live/LiveRing.tsx";
export {
  type JobLiveEntries,
  type JobLiveRef,
  type JobLiveState,
  JobLiveView,
} from "./app/services/JobLiveView.ts";
export { LiveFormat } from "./app/services/LiveFormat.ts";
export {
  ProjectTrail,
  type ProjectTrailCrumb,
} from "./app/services/ProjectTrail.ts";
export { useRank } from "./app/components/shared/useRank.ts";
export { AccountDeletionRegistry } from "./app/registries/AccountDeletionRegistry.ts";
export {
  AccountProviderUiRegistry,
  type AccountProviderConfigFieldsProps,
  type AccountProviderUi,
} from "./app/registries/AccountProviderUiRegistry.ts";
export {
  type ProjectBlocker,
  type ProjectBlockedAct,
  ProjectBlockerRegistry,
} from "./app/registries/ProjectBlockerRegistry.ts";
export {
  type AssistantSuggestionEntry,
  type AssistantSuggestionKey,
  AssistantSuggestionRegistry,
} from "./app/registries/AssistantSuggestionRegistry.ts";
export {
  type DashboardFilterEditorProps,
  type DashboardPickerContext,
  DashboardPickerRegistry,
  type DashboardScopeOption,
} from "./app/registries/DashboardPickerRegistry.ts";
export { DocumentSinkRegistry } from "./app/registries/DocumentSinkRegistry.ts";
export {
  type SettingsEntriesSection,
  SettingsEntriesRegistry,
} from "./app/registries/SettingsEntriesRegistry.ts";
export {
  type ShellExtension,
  ShellExtensionRegistry,
} from "./app/registries/ShellExtensionRegistry.ts";
export {
  type UserCardActionEntry,
  type UserCardActionProps,
  UserCardActionRegistry,
} from "./app/registries/UserCardActionRegistry.ts";
export { ElementReferenceBatcher } from "./app/components/shared/element/ElementReferenceBatcher.ts";
export {
  type ElementReferenceRow,
  type ElementReferenceRows,
  ElementReferenceRegistry,
  type ElementReferenceSet,
  type ReferenceState,
  type WikiLinkPreviewProps,
} from "./app/registries/ElementReferenceRegistry.ts";
export {
  ProjectLoaderRegistry,
  type ProjectLoaderSubject,
} from "./app/registries/ProjectLoaderRegistry.ts";
export { sideRead } from "./app/helpers/sideRead.ts";
export {
  clearModeHistory,
  lastModePath,
  rememberModePath,
} from "./app/helpers/modeHistory.ts";
export {
  PROJECT_MODE_KEY,
  type ProjectCreateDialogProps,
  type ProjectHeaderSubtitleContribution,
  type ProjectModeContribution,
  type ProjectModeDot,
  ProjectShellRegistry,
  SETTINGS_MODE_KEY,
} from "./app/registries/ProjectShellRegistry.ts";
export { visibleSettingsTabs } from "./app/components/project/settings/projectSettingsSections.ts";
export {
  type ReportsFilter,
  type ReportsTab,
  ReportsTabRegistry,
} from "./app/registries/ReportsTabRegistry.ts";
export {
  type ReportsFilterKey,
  ReportsUrlQuery,
} from "./app/services/ReportsUrlQuery.ts";
export {
  type CapabilityRowEntry,
  type CapabilityRowProps,
  CapabilityRowRegistry,
} from "./app/registries/CapabilityRowRegistry.ts";
export {
  type CardBlockRendererProps,
  CardBlockViewRegistry,
} from "./app/registries/CardBlockViewRegistry.ts";
export {
  default as CardBlockView,
  type CardBlockViewProps,
} from "./app/components/cards/CardBlockView.tsx";
export {
  type ResourceRailEntry,
  ResourceRailRegistry,
  type ResourceRailSubject,
} from "./app/registries/ResourceRailRegistry.ts";
export {
  type ProjectStatusBarContribution,
  ProjectStatusBarRegistry,
  type ProjectStatusBarSide,
} from "./app/registries/ProjectStatusBarRegistry.ts";
export {
  default as ProjectStatusBarButton,
  type ProjectStatusBarButtonProps,
} from "./app/components/project/status-bar/ProjectStatusBarButton.tsx";
export {
  default as ProjectStatusBarPopover,
  type ProjectStatusBarPopoverProps,
} from "./app/components/project/status-bar/ProjectStatusBarPopover.tsx";
export { useProjectStatusBar } from "./app/components/project/status-bar/useProjectStatusBar.ts";
export {
  default as LandingBranchList,
  type LandingBranch,
  type LandingBranchListProps,
} from "./app/components/project/landing/LandingBranchList.tsx";
export { default as LandNowButton } from "./app/components/project/landing/LandNowButton.tsx";
export { jobHref } from "../api/schemas/jobHref.ts";
export {
  type ComposerTrayCard,
  type ComposerTrayContext,
  type ComposerTrayEntry,
  ComposerTrayRegistry,
} from "./app/registries/ComposerTrayRegistry.ts";
export {
  default as ComposerTray,
  type ComposerTrayProps,
} from "./app/components/composer-tray/ComposerTray.tsx";
export {
  type JobChildCardContext,
  type JobChildCardEntry,
  JobChildCardRegistry,
  type JobChildCardPlacement,
  type JobChildCardRenderer,
  type JobChildCardStep,
} from "./app/registries/JobChildCardRegistry.ts";
export {
  type LinkedCollection,
  ResourceTabRegistry,
  type ResourceTabSubject,
} from "./app/registries/ResourceTabRegistry.ts";
export { I18n } from "./app/services/I18n.ts";
export { ThemesProvider } from "./app/services/ThemesProvider.ts";
export { ProjectScopeGrants } from "./app/services/ProjectScopeGrants.ts";
export { capabilityRegistry } from "./app/helpers/capabilityRegistry.ts";
export { setCurrentProject } from "./app/helpers/currentProjectWrite.ts";
export { descriptionSnippet } from "./app/helpers/descriptionSnippet.ts";
export {
  displayName,
  type DisplayNameUser,
  mentionHandle,
} from "../schemas/displayName.ts";
export { LORE_DOCS_ROOT } from "./app/helpers/docsUrl.ts";
export {
  matchMentions,
  mentionPattern,
  resolveMentionCapture,
} from "../schemas/mentions.ts";
export {
  capabilityOption,
  hasCapability,
} from "./app/helpers/projectCapabilities.ts";
export { canInProject } from "./app/helpers/projectRank.ts";
export { BrowserDownload } from "./app/services/BrowserDownload.ts";
export { PublicUrl } from "./app/services/PublicUrl.ts";
export { default as ProjectExportCard } from "./app/components/project/export/ProjectExportCard.tsx";
export { useProjectExport } from "./app/components/project/export/useProjectExport.ts";
export {
  SubscriptionBell,
  type SubscriptionBellProps,
} from "./app/components/shared/SubscriptionBell.tsx";
export {
  default as SubscriptionBellForm,
  type SubscriptionBellFormProps,
  type SubscriptionBellPick,
} from "./app/components/shared/SubscriptionBellForm.tsx";

// ---- modules a route or a lazy boundary loads (#E75, #Q2611) ----
//
// A module both statically and dynamically imported is hoisted into the
// static graph, and its page then ships no chunk of its own: the build's
// preload check refuses that. So a lazily loaded page is re-exported here
// only when another package renders it inline, and otherwise as types alone,
// which are erased and add no edge. A spec reaches the rest through
// `@lore/core/testing`, which nothing at runtime imports.
export { default as LazyProjectActivityPage } from "./app/components/project/activity/LazyProjectActivityPage.tsx";

/**
 * Core's routers in the app's router registry, so `useRouter()` and `<Link>`
 * are typed against their pages (#Q3187). Each package registers its own:
 * a page of another package is typed only where that package's barrel is
 * imported, which is where navigating to it makes sense anyway.
 */
declare module "alepha/react/router" {
  interface Routers {
    loreCore: CoreRouter;
    loreCoreProject: ProjectRouter;
    loreCoreHosts: HostRouter;
    loreCoreQuality: QualityRouter;
    loreCoreBuildReport: BuildReportRouter;
  }
}

/**
 * Core's canonical English dictionary in the app's dictionary registry
 * (#Q5454). Each package registers its own via `import type` so lazy chunks
 * stay separate.
 */
declare module "alepha/react/i18n" {
  interface Dictionaries {
    loreCore: typeof coreEn;
  }
}

// ---- hosts (#E166) ----
export { useAgentRunDefaults } from "./app/hooks/useAgentRunDefaults.ts";

declare module "alepha" {
  interface Hooks {
    /**
     * Somebody is turning on notifications to their phone (#Q5949): the
     * mobile app puts the phone's own question to them then.
     */
    "lore:push:wanted": {};
  }
}
