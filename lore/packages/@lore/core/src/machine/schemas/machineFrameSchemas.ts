import { type Infer, z } from "alepha";

import { machineVersionSchema } from "./machineVersionSchema.ts";

/**
 * What a machine says when its link opens, and again after every reconnect.
 */
export const machineHelloFrameSchema = z.object({
  type: z.literal("hello"),
  version: machineVersionSchema,
  platform: z.string().max(32),
  arch: z.string().max(32),
  modules: z.array(z.string().max(32)).max(16),
  /** The revision of the remote config the machine runs, 0 when none. */
  configRevision: z.integer().min(0),
});

/**
 * Where a command stands on the machine. `running` may repeat with a new
 * `step`; `done` and `failed` are terminal, and a terminal ack for an id the
 * machine already settled is sent again rather than dropped.
 */
export const machineAckFrameSchema = z.object({
  type: z.literal("ack"),
  id: z.uuid(),
  status: z.enum(["running", "done", "failed"]),
  step: z.string().max(32).optional(),
  reason: z.string().max(2000).optional(),
});

/**
 * Something that happened on the machine. `id` is the machine's own, so the
 * replay of a spooled event after a reconnect is recorded once.
 */
export const machineEventFrameSchema = z.object({
  type: z.literal("event"),
  id: z.string().min(1).max(64),
  kind: z.string().min(1).max(64),
  at: z.string().max(40),
  data: z.record(z.string(), z.any()).optional(),
});

/**
 * The machine's gauges, every `metrics:interval`.
 */
export const machineStatsFrameSchema = z.object({
  type: z.literal("stats"),
  at: z.string().max(40),
  gauges: z.record(z.string().max(64), z.number()),
});

/**
 * What the machine runs, whole, after any change.
 */
export const machineInventoryFrameSchema = z.object({
  type: z.literal("inventory"),
  at: z.string().max(40),
  data: z.record(z.string(), z.any()),
});

/**
 * The answer to a `config` frame: the revision applied, or why not.
 */
export const machineConfigAckFrameSchema = z.object({
  type: z.literal("config-ack"),
  revision: z.integer().min(1),
  status: z.enum(["applied", "refused"]),
  reason: z.string().max(2000).optional(),
});

/**
 * Every frame a machine sends over `/ws/machines`.
 */
export const machineClientFrameSchema = z.union([
  machineHelloFrameSchema,
  machineAckFrameSchema,
  machineEventFrameSchema,
  machineStatsFrameSchema,
  machineInventoryFrameSchema,
  machineConfigAckFrameSchema,
]);

export type MachineClientFrame = Infer<typeof machineClientFrameSchema>;

/**
 * Lore's answer to `hello`.
 */
export const machineWelcomeFrameSchema = z.object({
  type: z.literal("welcome"),
  machineId: z.uuid(),
});

/**
 * One command. The id is the contract: a redelivered command carries the
 * same id, and the machine runs it once.
 */
export const machineCommandFrameSchema = z.object({
  type: z.literal("command"),
  id: z.uuid(),
  kind: z.string().min(1).max(32),
  payload: z.record(z.string(), z.any()),
});

export type MachineCommandFrame = Infer<typeof machineCommandFrameSchema>;

/**
 * The configuration Lore holds for this machine, whole: the machine writes
 * it into its `config.json` in one rename and answers `config-ack`. Keys the
 * machine owns locally (`lore`) are never in it.
 */
export const machineConfigFrameSchema = z.object({
  type: z.literal("config"),
  revision: z.integer().min(1),
  config: z.record(z.string(), z.any()),
});

export type MachineConfigFrame = Infer<typeof machineConfigFrameSchema>;

/**
 * Every frame Lore sends over `/ws/machines`.
 */
export const machineServerFrameSchema = z.union([
  machineWelcomeFrameSchema,
  machineCommandFrameSchema,
  machineConfigFrameSchema,
]);

export type MachineServerFrame = Infer<typeof machineServerFrameSchema>;

/**
 * The payload of an `upgrade` command: one exact version, never a range, so
 * what a machine installs is what Lore asked for.
 */
export const machineUpgradePayloadSchema = z.object({
  version: machineVersionSchema,
});

export type MachineUpgradePayload = Infer<typeof machineUpgradePayloadSchema>;

export type MachineAckFrame = Infer<typeof machineAckFrameSchema>;
export type MachineHelloFrame = Infer<typeof machineHelloFrameSchema>;
export type MachineEventFrame = Infer<typeof machineEventFrameSchema>;
export type MachineStatsFrame = Infer<typeof machineStatsFrameSchema>;
export type MachineInventoryFrame = Infer<typeof machineInventoryFrameSchema>;
export type MachineConfigAckFrame = Infer<typeof machineConfigAckFrameSchema>;
