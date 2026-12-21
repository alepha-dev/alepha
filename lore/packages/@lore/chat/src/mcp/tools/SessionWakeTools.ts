import { ProjectTools } from "@lore/core/mcp";
import { $inject, z } from "alepha";
import { $tool } from "alepha/mcp";
import { BadRequestError } from "alepha/server";

import { ChatAssistantController } from "../../api/controllers/ChatAssistantController.ts";
import { chatSessionWakeResourceSchema } from "../../api/schemas/chatSessionWakeResourceSchema.ts";
import { ChatSessionWakes } from "../../api/services/ChatSessionWakes.ts";

/**
 * The wakes of an Agents session (#Q5803): the pending ones, their cancel,
 * a timer (`session_wake_in`, #Q5805) and an event (`session_wake_on`,
 * #Q5804). The twins of `lore session wake list`, `cancel`, `in` and `on`.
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

  session_wake_in = $tool({
    title: "Wake this session in N minutes",
    description:
      "Sets a timer that wakes your Agents session in `minutes` (1 to 1440): Lore then starts a turn in it on the member's behalf, with your `note` as its message, so you can check again on what has no event (an outside CI run, a branch on a forge, 'look again in a while'). Replaces the session's pending wake: a session holds at most one. Each wake is a paid turn, and a session takes at most 20 in a row, or 24 hours, before its member writes again; the answer says how many are left. Nothing re-arms on its own: in the woken turn, call this again only if what you wait for has not happened yet, and stop once it has. When Lore has an event for it (a quest's status, a job's end), use session_wake_on instead. `room` names another session of yours; without it, the session is your own.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: {
      params: z.object({
        minutes: z
          .integer()
          .min(1)
          .max(ChatSessionWakes.MAX_TIMER_MINUTES)
          .describe("Minutes from now, 1 to 1440."),
        note: z
          .string()
          .min(1)
          .max(500)
          .describe(
            "What to do when woken: the woken turn reads it as its message.",
          ),
        room: z
          .uuid()
          .describe(
            "The session's room id. Omitted, the session this call comes from.",
          )
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({
        wake: chatSessionWakeResourceSchema,
        wakesLeft: z
          .integer()
          .describe("Wakes left in a row before the member writes again."),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      return this.assistant.wakeChatSessionIn({
        params: { projectId },
        body: {
          minutes: params.minutes,
          note: params.note,
          ...(params.room ? { roomId: params.room } : {}),
        },
      });
    },
  });

  session_wake_on = $tool({
    title: "Wake this session when a quest changes or a job ends",
    description:
      "Wakes your Agents session when one quest changes status (`quest`, e.g. `#Q12`; with `status`, only when it reaches that status: `landing`, `completed`, ...) or when one agent job ends (`job`, its id), however it ends: succeeded, failed or cancelled; any other job, or any job while the project's Prompts is off, is refused, since its end raises nothing: set a timer for it. Lore then starts a turn in it on the member's behalf, with your `note` and what happened as its message: no polling. If the quest already has that status (or is already past it on the way in_progress, review, landing, completed), or the job already ended, it answers `reached` at once and asks nothing. Replaces the session's pending wake (at most one per session, a timer included), and expires after 24 hours. Each wake is a paid turn, and a session takes at most 20 in a row before its member writes again. `room` names another session of yours; without it, the session is your own.",
    annotations: { readOnlyHint: false, idempotentHint: false },
    schema: {
      params: z.object({
        quest: z
          .union([z.integer(), z.string()])
          .describe("The quest to watch: its number, `12` or `#Q12`.")
          .optional(),
        status: z
          .enum(ChatSessionWakes.QUEST_STATUSES)
          .describe(
            "Only wake when the quest reaches this status. Omitted, any change.",
          )
          .optional(),
        job: z.uuid().describe("The job to watch: its id.").optional(),
        note: z
          .string()
          .min(1)
          .max(500)
          .describe(
            "What to do when woken: the woken turn reads it as its message.",
          ),
        room: z
          .uuid()
          .describe(
            "The session's room id. Omitted, the session this call comes from.",
          )
          .optional(),
        ...this.projectParams,
      }),
      result: z.object({
        wake: chatSessionWakeResourceSchema.optional(),
        wakesLeft: z
          .integer()
          .describe("Wakes left in a row before the member writes again.")
          .optional(),
        reached: z
          .string()
          .describe("The target was already reached: no wake was asked.")
          .optional(),
      }),
    },
    handler: async ({ params }) => {
      const projectId = await this.projectTools.resolveProjectId(
        params.project,
        params.project_name,
      );
      const quest =
        params.quest === undefined
          ? undefined
          : SessionWakeTools.questNumber(params.quest);
      return this.assistant.wakeChatSessionOn({
        params: { projectId },
        body: {
          note: params.note,
          ...(params.room ? { roomId: params.room } : {}),
          ...(quest !== undefined ? { quest } : {}),
          ...(params.status ? { status: params.status } : {}),
          ...(params.job ? { job: params.job } : {}),
        },
      });
    },
  });

  /**
   * `12`, `"12"`, `"#12"`, `"#Q12"` or `"Q12"` as the number 12.
   */
  public static questNumber(value: number | string): number {
    const n =
      typeof value === "number"
        ? value
        : Number(value.trim().replace(/^#?q?/i, ""));
    if (!Number.isInteger(n) || n < 1) {
      throw new BadRequestError(`Not a quest number: ${value}`);
    }
    return n;
  }
}
