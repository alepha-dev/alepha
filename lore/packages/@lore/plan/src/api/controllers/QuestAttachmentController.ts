import { $ownsProject } from "@lore/core/api";
import { $inject, z } from "alepha";
import { $repository } from "alepha/orm";
import { $secure, OwnedResourceProvider } from "alepha/security";
import { $action } from "alepha/server";

import { type Quest, quests } from "../entities/quests.ts";
import { questResourceSchema } from "../schemas/questResourceSchema.ts";
import { QuestAttachmentService } from "../services/QuestAttachmentService.ts";
import { WorkBuckets } from "../services/WorkBuckets.ts";

/**
 * Quest attachment upload, listing, download, attach, and detach endpoints,
 * split out of `QuestController` (#E230, #Q5468) with exact action names and
 * HTTP paths preserved for `/api/_links` and CLI compatibility.
 */
export class QuestAttachmentController {
  protected readonly quests = $repository(quests);
  protected readonly owned = $inject(OwnedResourceProvider);
  protected readonly attachmentService = $inject(QuestAttachmentService);
  protected readonly buckets = $inject(WorkBuckets);

  public get attachments() {
    return this.buckets.questAttachments;
  }

  protected ownsQuest(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
    });
  }

  protected ownsQuestForWork(requires: string | string[]) {
    return $ownsProject({
      requires,
      repository: () => this.quests,
      param: "id",
      capability: "plan",
    });
  }

  uploadAttachment = $action({
    method: "POST",
    use: [$secure({ permissions: ["quest:create"] })],
    path: "/quests/attachments",
    schema: {
      body: z.object({
        file: z.file({ maxBytes: WorkBuckets.QUEST_MAX_SIZE_MB * 1024 * 1024 }),
      }),
      response: z.object({
        fileId: z.uuid(),
        url: z.string(),
      }),
    },
    handler: async ({ body, user }) =>
      this.attachmentService.upload(body.file, user),
  });

  addAttachment = $action({
    method: "POST",
    path: "/addAttachment/:id",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      body: z.object({
        fileId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ body, user }) =>
      this.attachmentService.addAttachment(
        this.owned.get<Quest>(),
        body.fileId,
        user,
      ),
  });

  listQuestAttachments = $action({
    path: "/listQuestAttachments/:id",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
      }),
      response: z.array(
        z.object({
          fileId: z.uuid(),
          name: z.string(),
          mimeType: z.string(),
          size: z.integer(),
        }),
      ),
    },
    handler: async () =>
      this.attachmentService.attachmentFilesOf(
        this.owned.get<Quest>().attachments ?? [],
      ),
  });

  getQuestAttachment = $action({
    path: "/getQuestAttachment/:id/:fileId",
    method: "GET",
    use: [this.ownsQuest("quest:read")],
    schema: {
      params: z.object({
        id: z.integer(),
        fileId: z.uuid(),
      }),
      response: z.object({
        id: z.uuid(),
        name: z.string(),
        mimeType: z.string(),
        size: z.integer(),
        data: z.string().describe("Base64-encoded file bytes."),
      }),
    },
    handler: async ({ params }) =>
      this.attachmentService.getAttachment(
        this.owned.get<Quest>(),
        params.fileId,
      ),
  });

  removeAttachment = $action({
    method: "POST",
    path: "/removeAttachment/:id/:fileId",
    use: [this.ownsQuestForWork("quest:update")],
    schema: {
      params: z.object({
        id: z.integer(),
        fileId: z.uuid(),
      }),
      response: questResourceSchema,
    },
    handler: async ({ params, user }) =>
      this.attachmentService.removeAttachment(
        this.owned.get<Quest>(),
        params.fileId,
        user,
      ),
  });
}
