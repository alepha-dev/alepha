import { auditResource } from "@lore/core/api";
import { $inject } from "alepha";
import { FileService } from "alepha/api/files";
import { $logger } from "alepha/logger";
import { $repository } from "alepha/orm";
import type { UserAccountToken } from "alepha/security";
import { NotFoundError } from "alepha/server";

import { type Quest, quests } from "../entities/quests.ts";
import type { QuestResource } from "../schemas/questResourceSchema.ts";
import { PlanAudits } from "./PlanAudits.ts";
import { QuestResourceMapper } from "./QuestResourceMapper.ts";
import { WorkBuckets } from "./WorkBuckets.ts";

/**
 * Quest attachment storage, ownership checks, metadata reads, and attach/detach
 * mutations extracted from `QuestController` (#E230, #Q5468).
 */
export class QuestAttachmentService {
  protected readonly log = $logger();
  protected readonly quests = $repository(quests);
  protected readonly fileService = $inject(FileService);
  protected readonly buckets = $inject(WorkBuckets);
  protected readonly audits = $inject(PlanAudits);
  protected readonly questMapper = $inject(QuestResourceMapper);

  /**
   * Upload a file into the quest attachments bucket.
   */
  public async upload(
    file: File,
    user: UserAccountToken,
  ): Promise<{ fileId: string; url: string }> {
    const stored = await this.buckets.questAttachments.upload(file, { user });
    return {
      fileId: stored.id,
      url: `/api/files/${stored.id}`,
    };
  }

  /**
   * Attach an already-uploaded file to a gate-loaded quest.
   */
  public async addAttachment(
    quest: Quest,
    fileId: string,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "attach a file to", [
      "draft",
      "todo",
      "in_progress",
      "on_hold",
      "shelved",
      "landing",
      "completed",
    ]);

    if (quest.attachments.includes(fileId)) {
      return this.questMapper.mapQuestToResource(quest, user);
    }

    const [owned] = await this.ownUploads([fileId], user);
    if (!owned) {
      throw new NotFoundError("File not found among your uploads");
    }

    const updated = await this.quests.updateById(quest.id, {
      attachments: [...quest.attachments, fileId],
    });
    await this.audits.quest.logSuccess(
      "attachment",
      auditResource("quest", updated, user, { added: fileId }),
    );

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * Name and type for each of a quest's attachments, in the order they were
   * attached. Ungated helper for callers that have already proven membership.
   */
  public async attachmentFilesOf(
    attachments: readonly string[],
  ): Promise<
    Array<{ fileId: string; name: string; mimeType: string; size: number }>
  > {
    if (attachments.length === 0) {
      return [];
    }

    const rows = await this.fileService.fileRepository.findMany({
      where: { id: { inArray: [...new Set(attachments)] } },
      columns: ["id", "name", "mimeType", "size"],
    });
    const byId = new Map(rows.map((row) => [row.id, row]));

    return attachments.flatMap((fileId) => {
      const file = byId.get(fileId);
      return file
        ? [
            {
              fileId,
              name: file.name,
              mimeType: file.mimeType,
              size: file.size,
            },
          ]
        : [];
    });
  }

  /**
   * Read one quest attachment's base64 bytes and metadata, enforcing that the
   * file belongs to `quest`.
   */
  public async getAttachment(quest: Quest, fileId: string) {
    if (!(quest.attachments ?? []).includes(fileId)) {
      throw new NotFoundError("Attachment not found on this quest");
    }

    const file = await this.fileService
      .getFileById(fileId)
      .catch(() => undefined);
    if (!file) {
      throw new NotFoundError("Attachment file missing");
    }

    const blob = await this.buckets.questAttachments.download(file);
    const data = Buffer.from(await blob.arrayBuffer()).toString("base64");

    return {
      id: file.id,
      name: file.name,
      mimeType: file.mimeType,
      size: file.size,
      data,
    };
  }

  /**
   * Remove an attachment from a gate-loaded quest and best-effort delete its
   * stored bytes when it lives in the quest attachments bucket.
   */
  public async removeAttachment(
    quest: Quest,
    fileId: string,
    user: UserAccountToken,
  ): Promise<QuestResource> {
    this.questMapper.assertTransition(quest, "remove an attachment from", [
      "draft",
      "todo",
      "in_progress",
      "on_hold",
      "shelved",
    ]);

    if (!quest.attachments.includes(fileId)) {
      throw new NotFoundError("Attachment not found on this quest");
    }

    const updatedAttachments = quest.attachments.filter((id) => id !== fileId);

    const file = await this.fileService
      .getFileById(fileId)
      .catch(() => undefined);
    if (file && file.bucket === this.buckets.questAttachments.name) {
      await this.fileService.deleteFile(file.id).catch((error) => {
        this.log.warn("Attachment bytes could not be deleted", {
          fileId: file.id,
          error,
        });
      });
    }

    const updated = await this.quests.updateById(quest.id, {
      attachments: updatedAttachments,
    });
    await this.audits.quest.logSuccess(
      "attachment",
      auditResource("quest", updated, user, { removed: fileId }),
    );

    return this.questMapper.mapQuestToResource(updated, user);
  }

  /**
   * The subset of `ids` that are files this user uploaded into the quest
   * bucket, in the order given.
   */
  public async ownUploads(
    ids: string[],
    user: UserAccountToken,
  ): Promise<string[]> {
    const wanted = [...new Set(ids)];
    if (wanted.length === 0) {
      return [];
    }
    const rows = await this.fileService.fileRepository.findMany({
      where: {
        id: { inArray: wanted },
        bucket: { eq: this.buckets.questAttachments.name },
        creator: { eq: user.id },
      },
    });
    const owned = new Set(rows.map((row) => row.id));
    return wanted.filter((id) => owned.has(id));
  }

  /**
   * Apply {@link ownUploads} to what a write ADDS to a quest: ids the quest
   * already lists stay as the merge left them, new ones must be the caller's
   * own uploads into the quest bucket.
   */
  public async withOwnEmbedded(
    current: string[],
    merged: string[],
    user: UserAccountToken,
  ): Promise<string[]> {
    const kept = merged.filter((id) => current.includes(id));
    const added = merged.filter((id) => !current.includes(id));
    return [...kept, ...(await this.ownUploads(added, user))];
  }

  /**
   * Filenames for a set of file ids, for quest edit history lines.
   */
  public async attachmentNames(ids: string[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return new Map();
    const rows = await this.fileService.fileRepository
      .findMany({ where: { id: { inArray: unique } } })
      .catch(() => []);
    return new Map(rows.map((row) => [row.id, row.name]));
  }
}
