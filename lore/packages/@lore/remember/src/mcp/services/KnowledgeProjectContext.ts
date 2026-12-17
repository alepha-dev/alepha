import { ProjectSecurityService, ResourceRegistry } from "@lore/core/api";
import { ProjectContextRegistry } from "@lore/core/mcp";
import { $inject, Alepha } from "alepha";
import { RankService } from "alepha/api/organizations";
import { currentUserAtom } from "alepha/security";
import { UnauthorizedError } from "alepha/server";

import { pinnedContentAtom } from "../../api/atoms/pinnedContentAtom.ts";
import { FolioReadService } from "../../api/services/FolioReadService.ts";
import { PinnedFolioFolder } from "../../api/services/PinnedFolioFolder.ts";

/**
 * Knowledge's section of `project_context`: the folio index and the pinned
 * folios, registered on core's `ProjectContextRegistry` (#E75, #Q2623).
 */
export class KnowledgeProjectContext {
  /**
   * Folio index cap. Sized so a project with 30 folios fits well under the
   * ~2K token orientation budget; beyond it the index would crowd out the
   * quest signal. Agents follow the `capped` flag and drill via `folio_list`
   * when they need the long tail.
   */
  public static readonly FOLIO_INDEX_CAP = 30;

  protected readonly alepha = $inject(Alepha);
  protected readonly registry = $inject(ProjectContextRegistry);
  protected readonly resources = $inject(ResourceRegistry);
  protected readonly projectSecurity = $inject(ProjectSecurityService);
  protected readonly ranks = $inject(RankService);
  protected readonly folioRead = $inject(FolioReadService);
  protected readonly pinnedFolder = $inject(PinnedFolioFolder);

  constructor() {
    this.registry.register({
      key: "knowledge.folios",
      order: 30,
      capability: "remember",
      context: ({ projectId }) => this.folios(projectId),
    });
  }

  protected async folios(projectId: number): Promise<Record<string, unknown>> {
    // ⚠️ ranks: imperative. `project_context` fans out into module sections
    // after checking `project:read`, so this section enforces `folio:read`
    // explicitly before reading the folio index and pinned folio bodies.
    const me = this.alepha.store.get(currentUserAtom);
    if (!me) {
      throw new UnauthorizedError("Authentication required");
    }
    await this.ranks.assert(
      await this.projectSecurity.organizationIdOf(projectId),
      "folio:read",
      me,
    );

    const cap = KnowledgeProjectContext.FOLIO_INDEX_CAP;
    // Fetch one over the cap to detect truncation without a separate count
    // query: cheap on D1 (single LIKE-free indexed range scan). The index
    // rows carry no body; only the pinned ones do, read beside them, since
    // those are the only bodies this call returns (#Q2636).
    const folios = await this.folioRead.treeEntries(projectId, cap + 1, true);
    const capped = folios.length > cap;
    const shown = capped ? folios.slice(0, cap) : folios;

    // The epic a folio is filed under, by number: through the `epic` kind
    // Work registers, read once for the page. Absent without Work.
    const epicIds = [
      ...new Set(
        shown.flatMap((folio) => (folio.epicId != null ? [folio.epicId] : [])),
      ),
    ];
    const epicNumberById = new Map(
      (
        await this.resources.describe("epic", projectId, epicIds.map(String))
      ).map((ref) => [Number(ref.id), ref.shortId]),
    );
    const items = shown.map((folio) => ({
      shortId: folio.shortId,
      title: folio.title,
      type: folio.type ?? "text",
      updatedAt: folio.updatedAt,
      // Omit when empty so agents seeing the field always trust it. The
      // schema field is optional; consumers fall back to title.
      summary: folio.summary?.trim() ? folio.summary : undefined,
      epicNumber:
        folio.epicId != null ? epicNumberById.get(folio.epicId) : undefined,
    }));

    // Pinned-folio content surface (the per-project AGENTS.md). Drop
    // protected folios: their content is ciphertext and useless to the agent.
    // Cap logic lives in `PinnedFolioFolder` so it can be unit-tested without
    // spinning the MCP transport.
    const { pinnedFolios, pinnedFoliosTruncated } = this.pinnedFolder.fold(
      folios
        .filter((f) => f.pinned && !f.protected && f.type === "text")
        // The controller already sorts (pinned DESC, updatedAt DESC), so
        // this slice is already newest-first.
        .map((f) => ({
          id: f.id,
          shortId: f.shortId,
          title: f.title,
          content: f.content ?? "",
        })),
      this.alepha.store.get(pinnedContentAtom).maxChars,
    );

    return {
      folios: { shown: items.length, capped, items },
      pinnedFolios,
      pinnedFoliosTruncated,
    };
  }
}
