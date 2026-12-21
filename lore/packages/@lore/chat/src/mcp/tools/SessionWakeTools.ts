import { ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";

import { ChatAssistantController } from "../../api/controllers/ChatAssistantController.ts";
import { chatSessionWakeResourceSchema } from "../../api/schemas/chatSessionWakeResourceSchema.ts";

/**
 * The wakes of an Agents session (#Q5803): the pending ones, and their
 * cancel. The twins of `lore session wake list` and `cancel`; the tools a
 * bot asks a wake with are the follow-ups' (`session_wake_in`,
 * `session_wake_on`).
 */
export class SessionWakeTools {
  protected readonly assistant = $inject(ChatAssistantController);
  protected readonly projectTools = $inject(ProjectTools);

  protected readonly projectParams = {
    project: z
      .integer()
      .describe("Project ID. Required if project_name is not provided.")
      .optional(),
    project_name: z
      .string()
      .describe("Project name (case-insensitive). Alternative to `project`.")
      .optional(),
  };

  session_wake_list = $tool({
    title: "List pending session wakes",
    description:
      "The pending wakes of your Agents sessions in a project, or of one session with `room` (its id): when each fires (a timer's wakeAt) or on what (an event), and the note the bot left. At most one per session. Each wake is a paid agent turn started on your behalf.",
    annotations: { readOnlyHint: true },
    schema: {
      params: z.object({
        room: z
          .uuid()
          .describe("The session's room id: only its pending wake.")
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({ wakes: z.array(chatSessionWakeResourceSchema) }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const { items } = await this.assistant.listChatSessionWakes({
        params: { projectId },
        query: params.room ? { roomId: params.room } : {},
      });
      return { wakes: items };
    },
  });

  session_wake_cancel = $tool({
    title: "Cancel a session wake",
    description:
      "Cancels a pending wake of an Agents session, by its id (session_wake_list): the session is not woken, and nothing is posted.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: {
      params: z.object({
        id: z.uuid().describe("The wake's id."),
        ...this.projectParams,
      }),
      result: z.object({ ok: z.boolean() }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.assistant.cancelChatSessionWake({
        params: { projectId, wakeId: params.id },
      });
    },
  });
}
