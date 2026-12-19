import {
  HOST_JOB_STATUSES,
  promptJobArgSchema,
  promptJobCauseSchema,
} from "@lore/core/schemas";
import { type Infer, z } from "alepha";

/**
 * Caller-scoped session metadata, overrides, available models, and chat skills
 * for the expanded Lore Bot Harness (#E223, #F1611, #Q5417) and `Job` Agent
 * Sessions (#E236, #Q5597).
 */
export const assistantSessionResourceSchema = z.object({
  /**
   * The agent this session belongs to (`"lore"`, `"job"`, or a project bot's
   * UUID), returned so reloading `/<project>/agents/<conversationId>` selects
   * the right bot in the sidebar and header (#Q5579, #Q5597).
   */
  agent: z.text().optional(),
  /**
   * Custom display title set via `renameAssistantConversation` (#Q5664).
   * Absent until renamed; UI falls back to the derived job or first-message
   * title when unset.
   */
  title: z.text().optional(),
  machineSlug: z.text().optional(),
  runner: z.text().optional(),
  /**
   * Absent for host-signed-in runners (e.g. Antigravity), where the UI shows
   * "signed in on the host".
   */
  accountName: z.text().optional(),
  model: z.text(),
  defaultModel: z.text().optional(),
  modelOverride: z.text().nullable().optional(),
  availableModels: z.array(
    z.object({
      id: z.text(),
      label: z.text(),
    }),
  ),
  source: z.enum(["write", "read", "none"]),
  defaultSource: z.enum(["write", "read", "none"]),
  sourceOverride: z.enum(["none"]).nullable().optional(),
  skills: z.array(
    z.object({
      name: z.text(),
      description: z.string().max(2000),
      args: z.array(
        z.object({
          name: z.text(),
          type: z.text(),
        }),
      ),
    }),
  ),
  workspace: z.text().optional(),
  ref: z.text().optional(),
  commit: z.text().optional(),
  warm: z.boolean(),
  contextTokens: z.integer().optional(),
  contextWindow: z.integer().optional(),
  turns: z.integer().optional(),
  lastTurnMs: z.integer().optional(),
  /**
   * Present only when the caller holds `machine:read`.
   */
  jobId: z.uuid().optional(),
  activeStatus: z.enum(["running", "paused", "idle"]),
  /**
   * Backing `host_jobs` metadata for `Job` Agent Sessions (#E236, #Q5597).
   */
  hostJob: z
    .object({
      id: z.uuid(),
      status: z.enum(HOST_JOB_STATUSES),
      prompt: z.text().optional(),
      args: z.array(promptJobArgSchema).optional(),
      cause: promptJobCauseSchema.optional(),
      branch: z.text().optional(),
      queuedAt: z.string(),
      startedAt: z.string().optional(),
      endedAt: z.string().optional(),
      costUsd: z.number().optional(),
      inputTokens: z.integer().optional(),
      outputTokens: z.integer().optional(),
      cacheReadTokens: z.integer().optional(),
      cacheWriteTokens: z.integer().optional(),
      turns: z.integer().optional(),
      pokeable: z.boolean().optional(),
      /**
       * Whether the current caller holds `machine:read` + `prompt.permission`
       * and may steer mid-run or reply to resume (#E236, #Q5598).
       */
      canSteer: z.boolean().optional(),
      /**
       * The extra permission required beyond `machine:read` to steer or resume
       * (for read-only viewer messaging, #E236, #Q5598).
       */
      steerPermission: z.text().optional(),
      pullRequests: z
        .array(
          z.object({
            number: z.integer(),
            title: z.text({ size: "rich" }),
            url: z.text({ size: "rich" }),
            state: z.text(),
          }),
        )
        .optional(),
    })
    .optional(),
});

export type AssistantSessionResource = Infer<
  typeof assistantSessionResourceSchema
>;
