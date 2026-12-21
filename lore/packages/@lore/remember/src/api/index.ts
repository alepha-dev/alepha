import { LoreCoreApi } from "@lore/core/api";
import { $module } from "alepha";

import { DirectoryController } from "./controllers/DirectoryController.ts";
import { FolioAttachmentController } from "./controllers/FolioAttachmentController.ts";
import { FolioController } from "./controllers/FolioController.ts";
import { FolioTableController } from "./controllers/FolioTableController.ts";
import { KnowledgeReportsController } from "./controllers/KnowledgeReportsController.ts";
import { FolioPurgeJobs } from "./jobs/FolioPurgeJobs.ts";
import { DirectoryResourceKind } from "./resources/DirectoryResourceKind.ts";
import { FolioResourceKind } from "./resources/FolioResourceKind.ts";
import { FolioAttachmentService } from "./services/FolioAttachmentService.ts";
import { FolioCardMetric } from "./services/FolioCardMetric.ts";
import { FolioCellCodec } from "./services/FolioCellCodec.ts";
import { FolioDeletion } from "./services/FolioDeletion.ts";
import { FolioDirectoryService } from "./services/FolioDirectoryService.ts";
import { FolioHistoryService } from "./services/FolioHistoryService.ts";
import { FolioLinkResolver } from "./services/FolioLinkResolver.ts";
import { FolioLive } from "./services/FolioLive.ts";
import { FolioNameService } from "./services/FolioNameService.ts";
import { FolioPreviewPolicy } from "./services/FolioPreviewPolicy.ts";
import { FolioReadService } from "./services/FolioReadService.ts";
import { FolioRecentlyDeleted } from "./services/FolioRecentlyDeleted.ts";
import { FolioRevisionService } from "./services/FolioRevisionService.ts";
import { FoliosByDirectoryMetric } from "./services/FoliosByDirectoryMetric.ts";
import { FoliosThisMonthMetric } from "./services/FoliosThisMonthMetric.ts";
import { FolioTableCellService } from "./services/FolioTableCellService.ts";
import { FolioTableColumnService } from "./services/FolioTableColumnService.ts";
import { FolioTableQueryService } from "./services/FolioTableQueryService.ts";
import { FolioTableRowService } from "./services/FolioTableRowService.ts";
import { FolioTableService } from "./services/FolioTableService.ts";
import { FolioTableSnapshotService } from "./services/FolioTableSnapshotService.ts";
import { FolioWriteService } from "./services/FolioWriteService.ts";
import { FolioWriteSource } from "./services/FolioWriteSource.ts";
import { KnowledgeBuckets } from "./services/KnowledgeBuckets.ts";
import { KnowledgeDashboard } from "./services/KnowledgeDashboard.ts";
import { KnowledgeDashboardMetrics } from "./services/KnowledgeDashboardMetrics.ts";
import { KnowledgeFileAccess } from "./services/KnowledgeFileAccess.ts";
import { KnowledgeProjectMerge } from "./services/KnowledgeProjectMerge.ts";
import { KnowledgeReportsSummary } from "./services/KnowledgeReportsSummary.ts";
import { PinnedFolioMetric } from "./services/PinnedFolioMetric.ts";
import { ProjectKnowledgeReportService } from "./services/ProjectKnowledgeReportService.ts";
import { RecentFoliosMetric } from "./services/RecentFoliosMetric.ts";
import { RememberAgentMemoryFolios } from "./services/RememberAgentMemoryFolios.ts";
import { RememberAudits } from "./services/RememberAudits.ts";
import { RememberExportSource } from "./services/RememberExportSource.ts";
import { RememberPrompts } from "./services/RememberPrompts.ts";

/**
 * The server half of `@lore/remember`, Lore as Obsidian: folios, their directories, attachments, revisions and names.
 *
 * It depends on `@lore/core` only: a feature that spans two modules goes through a core registry or a core link, never through an import of another feature module (`check:conventions`).
 *
 * Registered by `apps/lore/src/main.server.ts`, after every entry-level
 * substitution.
 *
 * @module
 */
export const LoreRememberApi = $module({
  name: "lore.remember.api",
  // Core first: booting this module alone boots what it depends on.
  imports: [LoreCoreApi],
  services: [
    // Folio changes to the open pages (#Q5959), told by every write.
    FolioLive,
    // Every bucket of the package, at boot: an upload looks its bucket up
    // by name, and the controllers that use one stay pure (#Q3404).
    KnowledgeBuckets,
    RememberAudits,
    KnowledgeReportsController,
    ProjectKnowledgeReportService,
    KnowledgeReportsSummary,
    FolioNameService,
    FolioDirectoryService,
    FolioAttachmentService,
    // Deleted folios (#Q3698): the hard deletion the purge shares, the
    // soft deletion with its restore, and the nightly purge.
    FolioDeletion,
    FolioRecentlyDeleted,
    FolioPurgeJobs,
    FolioHistoryService,
    // Table folios (#E144): the cell codec, 2-layer DAG services, and the facade.
    FolioCellCodec,
    FolioTableCellService,
    FolioTableColumnService,
    FolioTableRowService,
    FolioTableSnapshotService,
    FolioTableQueryService,
    FolioTableService,
    // Folio domain services behind FolioController (#Q5469).
    FolioLinkResolver,
    FolioReadService,
    FolioWriteService,
    FolioWriteSource,
    FolioRevisionService,
    // Folios in a project export (#E198).
    RememberExportSource,
    FolioResourceKind,
    DirectoryResourceKind,
    KnowledgeFileAccess,
    // A page may frame the PDF it read (#Q5962); nothing injects it.
    FolioPreviewPolicy,
    // Registers its project merge step (#Q2781); nothing injects it.
    KnowledgeProjectMerge,
    // The folio arg of the prompts registry (#Q4343); nothing injects it.
    RememberPrompts,
    // Remember's backing store for core's `AgentMemoryFolioPort` (#Q4897).
    RememberAgentMemoryFolios,
    FolioController,
    FolioTableController,
    DirectoryController,
    FolioAttachmentController,
    // The Knowledge tiles of #E77 (#Q2658), and their slots.
    KnowledgeDashboardMetrics,
    PinnedFolioMetric,
    // The Folio card (#E144, #Q3520).
    FolioCardMetric,
    RecentFoliosMetric,
    FoliosThisMonthMetric,
    FoliosByDirectoryMetric,
    KnowledgeDashboard,
  ],
});

// ---- re-exports, generated by the extraction (#E75) ----

export { folioHistoryAtom } from "./atoms/folioHistoryAtom.ts";
export { RememberAudits } from "./services/RememberAudits.ts";
export { DirectoryController } from "./controllers/DirectoryController.ts";
export { KnowledgeReportsController } from "./controllers/KnowledgeReportsController.ts";
export { FolioAttachmentController } from "./controllers/FolioAttachmentController.ts";
export { FolioController } from "./controllers/FolioController.ts";
export { FolioTableController } from "./controllers/FolioTableController.ts";
export { FolioAttachmentService } from "./services/FolioAttachmentService.ts";
export { FolioDirectoryService } from "./services/FolioDirectoryService.ts";
export { FolioRecentlyDeleted } from "./services/FolioRecentlyDeleted.ts";
export {
  type AppendedRevision,
  FolioHistoryService,
} from "./services/FolioHistoryService.ts";
export { FolioLive } from "./services/FolioLive.ts";
export { FolioNameService } from "./services/FolioNameService.ts";
export { FolioLinkResolver } from "./services/FolioLinkResolver.ts";
export { FolioReadService } from "./services/FolioReadService.ts";
export { FolioRevisionService } from "./services/FolioRevisionService.ts";
export { FolioWriteService } from "./services/FolioWriteService.ts";
export { FolioWriteSource } from "./services/FolioWriteSource.ts";
export { FolioSearchTerms } from "./services/FolioSearchTerms.ts";
export { FolioCellCodec } from "./services/FolioCellCodec.ts";
export { FolioTableCellService } from "./services/FolioTableCellService.ts";
export { FolioTableColumnService } from "./services/FolioTableColumnService.ts";
export { FolioTableQueryService } from "./services/FolioTableQueryService.ts";
export { FolioTableRowService } from "./services/FolioTableRowService.ts";
export { FolioTableSnapshotService } from "./services/FolioTableSnapshotService.ts";
export {
  type FolioRowInput,
  type FolioRowQuery,
  type FolioTableSnapshot,
  type FolioTableTarget,
  FolioTableService,
} from "./services/FolioTableService.ts";
export {
  FolioBundleWriter,
  type FolioExportInput,
  type FolioExportTable,
} from "./services/FolioBundleWriter.ts";
export { PinnedFolioFolder } from "./services/PinnedFolioFolder.ts";
