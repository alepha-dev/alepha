import { type Infer, z } from "alepha";

/**
 * Caller-scoped session metadata, overrides, available models, and chat skills
 * for the expanded Lore Bot Harness (#E223, #F1611, #Q5417).
 */
export const assistantSessionResourceSchema = z.object({
  /**
   * The agent this session belongs to (`"lore"` or a project bot's UUID),
   * returned so reloading `/<project>/agents/<conversationId>` selects the
   * right bot in the sidebar and header (#Q5579).
   */
  agent: z.text().optional(),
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
  source: z.enum(["read", "none"]),
  defaultSource: z.enum(["read", "none"]),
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
});

export type AssistantSessionResource = Infer<
  typeof assistantSessionResourceSchema
>;
