import { BestEffort, BotSignatures, ResourceLinkService } from "@lore/core/api";
import { displayName } from "@lore/core/schemas";
import { $inject } from "alepha";
import { $repository, DatabaseProvider } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { BadRequestError, NotFoundError } from "alepha/server";

import {
  type Folio,
  buildFolioSearchText,
  folios,
} from "../entities/folios.ts";
import { knowledgeRelations } from "../relations/knowledgeRelations.ts";
import { isRowsFolio } from "../schemas/folioTypeSchema.ts";
import { FolioHistoryService } from "./FolioHistoryService.ts";
import { FolioLive } from "./FolioLive.ts";
import { FolioReadService } from "./FolioReadService.ts";
import { FolioRevisionStatsService } from "./FolioRevisionStatsService.ts";
import { FolioTableService } from "./FolioTableService.ts";
import { FolioWriteService } from "./FolioWriteService.ts";

/**
 * Revision feed, history diffing, and revert orchestration for text and table
 * folios. Kept separate from {@link FolioHistoryService} so `FolioTableService`
 * can inject `FolioHistoryService` without creating a circular dependency.
 */
export class FolioRevisionService {
  protected readonly database = $inject(DatabaseProvider);
  protected readonly folios = $repository(folios);
  protected readonly revisionsWith = $repository(
    knowledgeRelations,
    "folioRevisions",
  );
  protected readonly historyService = $inject(FolioHistoryService);
  protected readonly revisionStats = $inject(FolioRevisionStatsService);
  protected readonly tables = $inject(FolioTableService);
  protected readonly linkService = $inject(ResourceLinkService);
  protected readonly bestEffort = $inject(BestEffort);
  protected readonly signatures = $inject(BotSignatures);
  protected readonly readService = $inject(FolioReadService);
  protected readonly writeService = $inject(FolioWriteService);
  protected readonly live = $inject(FolioLive);

  public async listProjectActivity(
    projectId: number,
    limit = 50,
    reader?: UserAccountToken,
  ) {
    const revisions = await this.revisionsWith.findMany({
      where: { folio: { projectId: { eq: projectId } } },
      orderBy: [{ column: "at", direction: "desc" }],
      limit,
      include: {
        folio: { select: ["id", "shortId", "title"] },
        author: {
          select: [
            "id",
            "username",
            "firstName",
            "lastName",
            "email",
            "picture",
          ],
        },
      },
    });

    const botOf = await this.signatures.resolve(
      projectId,
      reader,
      revisions.map((r) => r.bot),
    );

    return {
      items: revisions.map((r) => {
        const folio = r.folio;
        const u = r.author;
        return {
          id: r.id,
          at: r.at,
          action: r.action,
          source: r.source ?? undefined,
          byUserId: r.byUserId,
          byUsername: u ? displayName(u) : undefined,
          byAvatarUrl: u?.picture ? `/api/files/${u.picture}` : undefined,
          bot: botOf(r.bot),
          folioId: r.folioId,
          folioShortId: folio?.shortId ?? 0,
          folioTitle: folio?.title ?? "",
        };
      }),
    };
  }

  public async listHistory(folio: Folio, reader?: UserAccountToken) {
    const live = isRowsFolio(folio.type)
      ? await this.tables.encodeSnapshot(folio.id)
      : folio.content;
    const revisions = await this.revisionsWith.findMany({
      where: { folioId: { eq: folio.id } },
      orderBy: [
        { column: "at", direction: "desc" },
        { column: "id", direction: "desc" },
      ],
      include: {
        author: {
          select: [
            "id",
            "username",
            "firstName",
            "lastName",
            "email",
            "picture",
          ],
        },
      },
    });

    const botOf = await this.signatures.resolve(
      folio.projectId,
      reader,
      revisions.map((revision) => revision.bot),
    );

    return revisions.map((revision, index) => {
      const previous = revisions[index + 1];
      const before = previous
        ? this.historyService.contentOf(previous, live)
        : "";
      const after = this.historyService.contentOf(revision, live);
      const { added, removed } = this.revisionStats.lineDiff(before, after);
      const author = revision.author;

      return {
        id: revision.id,
        at: revision.at,
        action: revision.action,
        source: revision.source ?? undefined,
        pinned: revision.pinned,
        titleSnapshot: revision.titleSnapshot,
        summarySnapshot: revision.summarySnapshot,
        contentSnapshot: after,
        createdAt: revision.createdAt,
        folioId: revision.folioId,
        byUserId: revision.byUserId,
        byUsername: author ? displayName(author) : undefined,
        byAvatarUrl: author?.picture
          ? `/api/files/${author.picture}`
          : undefined,
        bot: botOf(revision.bot),
        linesAdded: added,
        linesRemoved: removed,
        words: this.revisionStats.wordCount(after),
        wordsBefore: this.revisionStats.wordCount(before),
        previousTitle:
          previous && previous.titleSnapshot !== revision.titleSnapshot
            ? previous.titleSnapshot
            : undefined,
      };
    });
  }

  public async revertHistory(
    folio: Folio,
    revisionId: string,
    user: UserAccountToken,
  ) {
    const revision = await this.historyService.findRevision(revisionId);
    if (!revision || revision.folioId !== folio.id) {
      throw new NotFoundError("Revision not found");
    }

    if (isRowsFolio(folio.type)) {
      return this.revertTable(folio, revision, user, revisionId);
    }

    const isProtected = folio.protected;
    const previousContent = folio.content;
    const content = this.historyService.contentOf(revision, previousContent);

    // The name, the revisions and the row are one write (#Q6441), as in
    // `FolioWriteService.update`: nothing in here may catch a failed
    // statement and go on, so the write's origin is read before.
    const origin = await this.historyService.origin();
    const { updated, plan } = await this.database.transactional(async () => {
      const title = await this.writeService.reserveTitle(
        folio.id,
        folio,
        revision.titleSnapshot,
        folio.directoryId ?? null,
      );
      const plan = await this.historyService.prepareRevision(
        folio.id,
        user.id,
        "revert",
        previousContent,
        origin,
      );
      const updated: Folio = {
        ...folio,
        title,
        content,
        summary: revision.summarySnapshot,
        searchText: isProtected
          ? ""
          : buildFolioSearchText({
              title,
              summary: revision.summarySnapshot,
              content,
            }),
      };
      await this.folios.save(updated);
      return { updated, plan };
    });

    if (!isProtected) {
      await this.bestEffort.run("revertFolio: link sync failed", () =>
        this.linkService.syncLinks(
          this.writeService.folioSource(updated),
          content,
        ),
      );
    }
    await this.bestEffort.run("revertFolio: revision failed", () =>
      this.historyService.recordRevision(updated, user.id, plan),
    );
    await this.writeService.logFolio("revert", updated, user, {
      revisionId,
    });
    const [stamped] = await this.readService.withEpics([updated]);
    await this.live.changed({
      projectId: updated.projectId,
      folioId: updated.id,
      updatedAt: updated.updatedAt,
      tree: updated.title !== folio.title,
    });
    return stamped;
  }

  /**
   * {@link revertHistory} for a table (#Q3513): its columns and rows go
   * back in the same transaction as its name and its row (#Q6441).
   */
  protected async revertTable(
    folio: Folio,
    revision: NonNullable<
      Awaited<ReturnType<FolioHistoryService["findRevision"]>>
    >,
    user: UserAccountToken,
    revisionId: string,
  ) {
    const userId = user.id;
    const previous = await this.tables.encodeSnapshot(folio.id);
    const data = this.tables.decodeSnapshot(
      this.historyService.contentOf(revision, previous),
    );
    if (!data) {
      throw new BadRequestError(
        "This revision cannot be restored: its snapshot of the table cannot be read.",
      );
    }
    const origin = await this.historyService.origin();
    const { updated, plan } = await this.database.transactional(async () => {
      const title = await this.writeService.reserveTitle(
        folio.id,
        folio,
        revision.titleSnapshot,
        folio.directoryId ?? null,
      );
      const plan = await this.historyService.prepareRevisionLazy(
        folio.id,
        userId,
        "revert",
        async () => previous,
        origin,
      );
      await this.tables.restoreSnapshot(folio, data, userId, origin);
      const updated: Folio = {
        ...folio,
        title,
        summary: revision.summarySnapshot,
        searchText: buildFolioSearchText({
          title,
          summary: revision.summarySnapshot,
        }),
      };
      await this.folios.save(updated);
      return { updated, plan };
    });
    await this.bestEffort.run("revertFolio: link sync failed", () =>
      this.tables.syncReferenceLinks(updated),
    );
    await this.bestEffort.run("revertFolio: revision failed", () =>
      this.historyService.recordRevision(updated, userId, plan),
    );
    await this.writeService.logFolio("revert", updated, user, { revisionId });
    const [stamped] = await this.readService.withEpics([updated]);
    await this.live.changed({
      projectId: updated.projectId,
      folioId: updated.id,
      updatedAt: updated.updatedAt,
      rows: true,
      tree: updated.title !== folio.title,
    });
    return stamped;
  }
}
