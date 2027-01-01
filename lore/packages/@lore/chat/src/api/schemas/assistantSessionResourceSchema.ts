import {
  HOST_JOB_STATUSES,
  promptJobArgSchema,
  promptJobCauseSchema,
} from "@lore/core/schemas";
import { type Infer, z } from "alepha";

import { botUnavailableSchema } from "./botUnavailableSchema.ts";

/**
 * What a session that writes has not pushed (#Q6492).
 */
export const assistantKeptWorkSchema = z.object({
  /**
   * `kept` until `deletesAt` (absent when its host did not say), `forever`
   * on a host that never deletes, `deleted` once the day is past.
   */
  state: z.enum(["kept", "forever", "deleted"]),
  /**
   * The session's own worktree, where its next message goes on. Otherwise
   * one it left on `machine` when it moved to another host or agent.
   */
  here: z.boolean(),
  machine: z.text().optional(),
  commits: z.integer().optional(),
  changes: z.integer().optional(),
  /**
   * The host restarted under the last job: there may be nothing to push.
   */
  unread: z.boolean().optional(),
  deletesAt: z.datetime().optional(),
});

export type AssistantKeptWork = Infer<typeof assistantKeptWorkSchema>;

/**
 * A machine a new session may be started on (#Q6746). `blocked` says why it
 * cannot take one now: offline, or its Bay is too old to chat.
 */
export const assistantMachineSchema = z.object({
  id: z.uuid(),
  slug: z.text(),
  blocked: z.enum(["offline", "upgrade"]).optional(),
});

export type AssistantMachine = Infer<typeof assistantMachineSchema>;

/**
 * Another agent a new session may run, signed in on the machine itself, with
 * its models there (#Q6842). A model id may exist for two agents, so a pick
 * is the pair.
 */
export const assistantMachineAgentSchema = z.object({
  agent: z.text(),
  models: z.array(
    z.object({
      id: z.text(),
      label: z.text(),
    }),
  ),
});

export type AssistantMachineAgent = Infer<typeof assistantMachineAgentSchema>;

/**
 * Caller-scoped session metadata, overrides, available models, and chat skills
 * for the expanded Lore Bot Harness (#E223, #F1611, #Q5417) and `Job` Agent
 * Sessions (#E236, #Q5597).
 */
export const assistantSessionResourceSchema = z.object({
  /**
   * The agent this session belongs to (`"lore"`, `"job"`, or a project bot's
   * UUID), returned so reloading `/<project>/sessions/<conversationId>` selects
   * the right bot in the sidebar and header (#Q5579, #Q5597).
   */
  agent: z.text().optional(),
  /**
   * Why its bot cannot answer now, absent while it can (#Q6607).
   */
  unavailable: botUnavailableSchema.optional(),
  /**
   * The title the member set via `renameAssistantConversation` (#Q5664),
   * else the one the bot gave the session with its first answer (#Q5987).
   * Absent without either; the UI then falls back to the derived job or
   * first-message title.
   */
  title: z.text().optional(),
  machineSlug: z.text().optional(),
  /**
   * The machine the session runs on, or would start on, even while it cannot
   * answer (#Q6746).
   */
  machineId: z.uuid().optional(),
  /**
   * The member picked that machine for this session, which stays on it.
   * Absent, the session follows its bot's machine, or the project's default.
   */
  machinePicked: z.boolean().optional(),
  /**
   * The project's machines, for a member who may read them, when there is a
   * choice: two that chat or more (#Q6746).
   */
  machines: z.array(assistantMachineSchema).optional(),
  runner: z.text().optional(),
  /**
   * Absent for host-signed-in runners (e.g. Antigravity), where the UI shows
   * "signed in on the host".
   */
  accountName: z.text().optional(),
  model: z.text(),
  defaultModel: z.text().optional(),
  modelOverride: z.text().nullable().optional(),
  /**
   * The models of `runner`, the bot's own agent.
   */
  availableModels: z.array(
    z.object({
      id: z.text(),
      label: z.text(),
    }),
  ),
  /**
   * The other agents signed in on the machine, for a session not started
   * yet: absent while the machine is still to be chosen (#Q6842).
   */
  machineAgents: z.array(assistantMachineAgentSchema).optional(),
  source: z.enum(["write", "read", "none"]),
  defaultSource: z.enum(["write", "read", "none"]),
  sourceOverride: z.enum(["none", "write"]).nullable().optional(),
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
  /**
   * Absent when nothing is kept, or while a job runs (#Q6492).
   */
  kept: z.array(assistantKeptWorkSchema).optional(),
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
      /**
       * Sent, and its machine has not picked it up (#Q6536).
       */
      awaitsMachine: z.boolean().optional(),
      prompt: z.text().optional(),
      /**
       * What the session is called until somebody renames it, as the Agents
       * sidebar lists it (#Q5887).
       */
      title: z.text().optional(),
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
    })
    .optional(),
});

export type AssistantSessionResource = Infer<
  typeof assistantSessionResourceSchema
>;
