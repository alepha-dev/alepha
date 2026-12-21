import { chunkList } from "@lore/core/api";
import { $inject } from "alepha";
import { FileService, files } from "alepha/api/files";
import { $repository, $sequence, DbEntityNotFoundError, sql } from "alepha/orm";
import { BadRequestError, NotFoundError } from "alepha/server";

// A zero-dependency pure helper, deliberately shared with the browser: the
// two writers and the reader of an `assets/` reference must agree on the
// encoding exactly, and a second copy here is how that stops being true.
import {
  folioAssetPath,
  folioAssetReferenceForms,
} from "../../schemas/folioAssetReference.ts";
import {
  type FolioAttachment,
  folioAttachments,
} from "../entities/folioAttachments.ts";
import { folios } from "../entities/folios.ts";
import { FOLIO_ATTACHMENT_BUCKET } from "../schemas/folioAttachmentLimits.ts";
import type { FolioFile } from "../schemas/folioFileSchema.ts";
import type { HydratedFolioAttachment } from "../schemas/hydratedFolioAttachmentSchema.ts";
import { FolioHistoryService } from "./FolioHistoryService.ts";
import { FolioLive } from "./FolioLive.ts";

/**
 * Lore-side attachment operations on top of the framework `FileService`. The
 * framework owns the bytes + the upload/download flow; we own the
 * placement of an attachment on its folio and the sibling-name rule.
 *
 * The bucket name `archive-blobs` is allocated here so per-project
 * separation isn't required at the framework layer — each folio_blob
 * row maps to one `files` row with `bucket = 'archive-blobs'`. Kept as
 * `archive-blobs` rather than renamed to `folio-attachments`: it's a value
 * already persisted on every existing `files` row, not just an
 * in-code identifier — same reasoning that keeps
 * `FeedbackRateLimiter.ATTACHMENT_BUCKET` at `"petition-attachments"`
 * after the Petitions → Feedback rename.
 */
export class FolioAttachmentService {
  /**
   * Static so `FolioAttachmentController.folioBucket` can name it from a field
   * initializer, the same way `FeedbackRateLimiter.ATTACHMENT_BUCKET` is
   * read by `FeedbackController`.
   */
  static readonly BUCKET = FOLIO_ATTACHMENT_BUCKET;

  protected readonly attachments = $repository(folioAttachments);
  protected readonly folioRows = $repository(folios);
  protected readonly frameworkFiles = $repository(files);
  protected readonly fileService = $inject(FileService);
  protected readonly history = $inject(FolioHistoryService);
  protected readonly live = $inject(FolioLive);
  protected readonly blobShortId = $sequence();

  public async findById(fileId: string): Promise<FolioAttachment | undefined> {
    return this.attachments.findOne({ where: { fileId: { eq: fileId } } });
  }

  public async findByShortId(
    projectId: number,
    shortId: number,
  ): Promise<FolioAttachment | undefined> {
    return this.attachments.findOne({
      where: {
        projectId: { eq: projectId },
        shortId: { eq: shortId },
      },
    });
  }

  /**
   * Every attachment on one folio, which is the only listing the UI or
   * an export ever needs — an attachment has no existence outside its
   * folio.
   */
  public async listByFolio(folioId: string): Promise<FolioAttachment[]> {
    return this.attachments.findMany({
      where: { folioId: { eq: folioId } },
      orderBy: [{ column: "name", direction: "asc" }],
      limit: 1000,
    });
  }

  /**
   * `listByFolio`, joined with the framework `files` rows that carry the
   * size / mimeType / checksum every listing displays.
   *
   * Two queries regardless of how many attachments the folio has. The
   * caller this replaced (`FolioAttachmentController.listAttachments`) hydrated one attachment at
   * a time and each hydrate was itself two queries — 2N+1 for a list that
   * loads on every folio open. Both readers go through here now, so the
   * shape can only be built one way.
   */
  public async listHydratedByFolio(
    folioId: string,
  ): Promise<HydratedFolioAttachment[]> {
    const attachments = await this.listByFolio(folioId);
    if (attachments.length === 0) return [];
    const rows = await this.frameworkFiles.findMany({
      where: { id: { inArray: attachments.map((b) => b.fileId) } },
    });
    const fileById = new Map(rows.map((f) => [f.id, f]));
    const hydrated: HydratedFolioAttachment[] = [];
    for (const attachment of attachments) {
      const file = fileById.get(attachment.fileId);
      // A attachment whose framework file went missing is skipped rather than
      // rendered half-empty — same call the per-row `hydrate` made by
      // returning `undefined` and being filtered out.
      if (!file) continue;
      hydrated.push({
        id: attachment.fileId,
        shortId: attachment.shortId,
        projectId: attachment.projectId,
        folioId: attachment.folioId,
        name: attachment.name,
        createdAt: attachment.createdAt,
        updatedAt: attachment.updatedAt,
        size: file.size,
        mimeType: file.mimeType,
        sha256: file.checksum,
        originalName: file.originalName,
        tags: file.tags,
        addedBy: file.creator
          ? { userId: file.creator, name: file.creatorName }
          : undefined,
      });
    }
    return hydrated;
  }

  /**
   * The stored file of each `file` folio among these, by folio id (#Q5961).
   * Reads nothing when there is none, which is most projects' lists.
   */
  public async filesOf(
    rows: ReadonlyArray<{ id: string; type: string }>,
  ): Promise<Map<string, FolioFile>> {
    const ids = rows.filter((row) => row.type === "file").map((row) => row.id);
    if (ids.length === 0) return new Map();
    const placed = await this.attachments.findMany({
      where: { folioId: { inArray: ids } },
      columns: ["fileId", "folioId", "name"],
    });
    const stored = new Map(
      (
        await this.frameworkFiles.findMany({
          where: { id: { inArray: placed.map((row) => row.fileId) } },
          columns: ["id", "mimeType", "size"],
        })
      ).map((file) => [file.id, file]),
    );
    const found = new Map<string, FolioFile>();
    for (const row of placed) {
      const file = stored.get(row.fileId);
      if (!file) continue;
      found.set(row.folioId, {
        id: row.fileId,
        name: row.name,
        mimeType: file.mimeType,
        size: file.size,
      });
    }
    return found;
  }

  /**
   * Refuse a file that was never uploaded to this bucket, or that a folio
   * already holds: one `files` row belongs to one folio. With `userId`,
   * refuse somebody else's upload too: until a folio holds it, a file is its
   * uploader's alone to read.
   */
  public async assertUploaded(fileId: string, userId?: string): Promise<void> {
    const [file, placed] = await Promise.all([
      this.frameworkFiles.findOne({ where: { id: { eq: fileId } } }),
      this.findById(fileId),
    ]);
    if (!file || (userId && file.creator && file.creator !== userId)) {
      throw new BadRequestError("Framework file row not found — upload first");
    }
    if (file.bucket !== FolioAttachmentService.BUCKET) {
      throw new BadRequestError(
        `Framework file is in bucket '${file.bucket}', expected '${FolioAttachmentService.BUCKET}'`,
      );
    }
    if (placed) {
      throw new BadRequestError("This file already belongs to a folio.");
    }
  }

  /**
   * Hang an uploaded file on a folio, under this very name.
   */
  public async place(input: {
    projectId: number;
    folioId: string;
    name: string;
    fileId: string;
  }): Promise<FolioAttachment> {
    return this.attachments.create({
      fileId: input.fileId,
      projectId: input.projectId,
      folioId: input.folioId,
      shortId: await this.blobShortId.next(String(input.projectId)),
      name: input.name,
    });
  }

  /**
   * Register a folio attachment on top of an already-uploaded framework
   * file. Caller is responsible for the upload flow (typically via
   * framework `FileController` endpoints — Lore does not currently
   * expose an MCP-side upload; uploads happen via HTTP). We wire the
   * metadata and resolve the name.
   *
   * The framework file must already exist and live in the
   * `archive-blobs` bucket — both are validated here. The name is
   * auto-suffixed on collision with another attachment of the same
   * folio.
   */
  public async register(input: {
    projectId: number;
    folioId: string;
    name: string;
    fileId: string;
  }): Promise<FolioAttachment> {
    await this.assertUploaded(input.fileId);

    const folio = await this.folioRows.findOne({
      where: { id: { eq: input.folioId } },
    });
    if (!folio || folio.projectId !== input.projectId) {
      throw new BadRequestError("Target folio not found in this project");
    }
    if (folio.type === "file") {
      throw new BadRequestError(
        "This folio is a file: it holds that one file and no attachment. Create another folio for this one.",
      );
    }

    const name = await this.autoSuffix(input.name, input.folioId);
    const attachment = await this.place({ ...input, name });
    await this.live.changed({
      projectId: input.projectId,
      folioId: input.folioId,
    });
    return attachment;
  }

  public async rename(fileId: string, name: string): Promise<FolioAttachment> {
    const attachment = await this.findById(fileId);
    if (!attachment) throw new NotFoundError("Blob not found");
    const nextName = await this.autoSuffix(name, attachment.folioId, fileId);
    const renamed = await this.attachments.updateById(fileId, {
      name: nextName,
    });
    await this.rewriteReferences(attachment.folioId, attachment.name, nextName);
    await this.live.changed({
      projectId: attachment.projectId,
      folioId: attachment.folioId,
    });
    return renamed;
  }

  /**
   * Repoint every `assets/<old>` reference in the owning folio at the new
   * name.
   *
   * The cost of addressing attachments by name rather than by id (which is
   * what makes an export portable): a rename
   * that skipped this would leave every embed in the document resolving to
   * nothing, silently, with the image still present in the panel.
   *
   * Deliberately NOT done for a protected folio: `content` there is a
   * client-side encryption envelope the server cannot read, let alone
   * rewrite. Attachments on a protected folio are refused upstream, so this
   * is a guard against a folio that was encrypted after the fact rather
   * than a reachable path.
   */
  protected async rewriteReferences(
    folioId: string,
    from: string,
    to: string,
  ): Promise<void> {
    if (from === to) return;
    const folio = await this.folioRows.findOne({
      where: { id: { eq: folioId } },
    });
    if (!folio?.content || folio.protected) return;

    const forms = folioAssetReferenceForms(from);
    if (!forms.some((form) => folio.content.includes(form))) return;

    // History keeps the pre-rename body: the head revision reads the live
    // content, which is about to change without a revision of its own.
    await this.history.materializeHead(folioId, folio.content);

    // In the database, not in JS (#Q2550): a JS rewrite of the row read
    // above overwrote any edit that landed in between. One UPDATE of
    // nested `replace()`s over every form of the reference, guarded by
    // `LIKE` so a folio whose references are already gone is not touched.
    // Through the Repository rather than `query()`, so `updatedAt` and the
    // version move and the editor's own version-guarded save sees it.
    // The replacement goes through `folioAssetPath` rather than
    // `encodeURIComponent` so it cannot drift from what the reader accepts:
    // the difference is parentheses, which `autoSuffix` puts in every
    // collision name.
    //
    // `searchText` moves in the same statement (#Q2559), or search keeps
    // matching the old name until the folio is next saved. It is the
    // lowercased content, so the same rewrite applies to the lowercased
    // forms. Lowercased here in JS, never with SQL `lower()`, which folds
    // ASCII only on SQLite and would disagree with `buildFolioSearchText`.
    const t = this.folioRows.table;
    const replacement = `](${folioAssetPath(to)})`;
    let content = sql`${t.content}`;
    let searchText = sql`${t.searchText}`;
    for (const form of forms) {
      content = sql`replace(${content}, ${form}, ${replacement})`;
      searchText = sql`replace(${searchText}, ${form.toLowerCase()}, ${replacement.toLowerCase()})`;
    }
    await this.folioRows
      .updateOne(
        {
          id: { eq: folioId },
          protected: { eq: false },
          or: forms.map((form) => ({ content: { like: `%${form}%` } })),
        },
        { content, searchText },
      )
      .catch((error: unknown) => {
        // The references went away meanwhile: nothing to rewrite.
        if (!(error instanceof DbEntityNotFoundError)) throw error;
      });
  }

  /**
   * First free name of the form `base`, `base (1)`, `base (2)`, … among
   * the attachments of `folioId`. Drive-style, and the same shape
   * `FolioNameService.autoSuffix` gives folios and directories — but
   * resolved against this folio's own attachments rather than the
   * `folio_names` reservation table, which attachments left when they
   * stopped being siblings of anything.
   *
   * `exceptFileId` skips the row being renamed. Without it a rename
   * that only changes case ("Abc" → "abc") would count the entity's own
   * current name as a collision and resolve to "abc (1)".
   */
  public async autoSuffix(
    desired: string,
    folioId: string,
    exceptFileId?: string,
  ): Promise<string> {
    const siblings = await this.attachments.findMany({
      where: { folioId: { eq: folioId } },
      columns: ["fileId", "name"],
      limit: 1000,
    });
    const taken = new Set(
      siblings
        .filter((row) => row.fileId !== exceptFileId)
        .map((row) => row.name.trim().toLowerCase()),
    );

    const wanted = desired.trim();
    if (!taken.has(wanted.toLowerCase())) return wanted;

    const { stem, ext } = this.splitExtension(wanted);
    for (let n = 1; n < 10_000; n++) {
      const candidate = ext ? `${stem} (${n})${ext}` : `${stem} (${n})`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    throw new BadRequestError(
      "Too many attachments with this name on this folio",
    );
  }

  /**
   * Drive-style split: `stem` without the trailing extension, `ext`
   * with its leading dot (or "" when there is none). A dotfile like
   * `.gitignore` is all stem, matching Drive.
   */
  protected splitExtension(name: string): { stem: string; ext: string } {
    if (name.startsWith(".")) return { stem: name, ext: "" };
    const index = name.lastIndexOf(".");
    if (index <= 0) return { stem: name, ext: "" };
    return { stem: name.slice(0, index), ext: name.slice(index) };
  }

  /**
   * Delete the attachment row AND the underlying framework file, so the bytes
   * are reclaimed. For v1 delete is hard delete.
   *
   * ⚠️ **There is no physical foreign key from `folio_blobs.fileId` to
   * `files.id`**, whatever this file used to say. It claimed the delete
   * cascaded from the framework row down to the overlay; nothing did,
   * so every attachment deleted here left its `folio_blobs` row behind
   * pointing at a file that no longer existed. Adding the constraint
   * means a table rebuild, and a rebuild on D1 is the cascade-wipe this
   * app has already been bitten by once - see "Migration safety on D1"
   * in `apps/lore/AGENTS.md`. The relationship is therefore logical, and
   * this method is what enforces it.
   *
   * The overlay goes first. The reverse order leaves, on a failure in
   * between, a row that resolves to nothing - which the folio renders as
   * a broken attachment. Losing the bytes and keeping nothing is the
   * better half of that trade.
   */
  public async delete(fileId: string): Promise<void> {
    const attachment = await this.findById(fileId);
    if (!attachment) throw new NotFoundError("Blob not found");
    const folio = await this.folioRows.findOne({
      where: { id: { eq: attachment.folioId } },
    });
    if (folio?.type === "file") {
      throw new BadRequestError(
        "This file is the folio itself: delete the folio instead.",
      );
    }

    await this.attachments.deleteById(fileId);

    // Checked rather than caught: the framework row may already be gone
    // (this is exactly the orphan state that existed before), and
    // `deleteFile` answers a missing row with a throw.
    const file = await this.frameworkFiles.findOne({
      where: { id: { eq: fileId } },
    });
    if (file) {
      await this.fileService.deleteFile(fileId);
    }
    await this.live.changed({
      projectId: attachment.projectId,
      folioId: attachment.folioId,
    });
  }

  /**
   * Reclaim every attachment of a folio: the overlay rows, the framework
   * file rows, and the bytes behind them.
   *
   * Called BEFORE the folio row goes, and that ordering is the whole
   * point: `folio_blobs.folioId` cascades, so once the folio is deleted
   * the overlay rows are gone and with them the only record of which
   * files belonged to it. Deleting a folio used to leave its images in
   * the bucket forever, paid for and unreachable.
   *
   * Returns how many were reclaimed, which is what makes it assertable.
   */
  /**
   * The framework file ids behind every attachment of these folios.
   */
  public async fileIdsOf(folioIds: readonly string[]): Promise<string[]> {
    const rows = await this.attachments.findMany({
      where: { folioId: { inArray: [...folioIds] } },
      columns: ["fileId"],
    });
    return rows.map((row) => row.fileId);
  }

  /**
   * Delete the attachment rows of these folios, and nothing in storage.
   * The first half of a subtree delete: the bytes go last (#Q2550).
   */
  public async deleteRowsOf(folioIds: readonly string[]): Promise<void> {
    if (folioIds.length === 0) return;
    await this.attachments.deleteMany({ folioId: { inArray: [...folioIds] } });
  }

  /**
   * Delete framework files, rows and bytes, in batches.
   */
  public async deleteFiles(fileIds: readonly string[]): Promise<void> {
    for (const batch of chunkList(fileIds)) {
      await this.fileService.deleteFiles(batch);
    }
  }

  public async deleteByFolio(folioId: string): Promise<number> {
    const attachments = await this.attachments.findMany({
      where: { folioId: { eq: folioId } },
      columns: ["fileId"],
    });
    if (attachments.length === 0) return 0;

    const ids = attachments.map((attachment) => attachment.fileId);
    await this.attachments.deleteMany({ fileId: { inArray: ids } });
    // One round trip per bucket, and it tolerates ids whose file row has
    // already gone.
    await this.fileService.deleteFiles(ids);
    return ids.length;
  }
}
