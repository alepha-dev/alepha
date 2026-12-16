import { z } from "alepha";
import type { ActionPrimitive } from "alepha/server";

import { machineRunningVersionSchema } from "./machineVersionSchema.ts";

/**
 * The machine API: what every `/api/machines/*` action takes and answers.
 *
 * Lore's controllers declare their `$action`s with these objects, and Bay
 * types its `$client<MachineApi>` with {@link MachineApi}, so neither side
 * can drift from the other without failing to compile.
 */

const authorization = z.object({ authorization: z.string().optional() });

const command = z.object({ id: z.uuid() });

export const machineEnrolSchema = {
  headers: authorization,
  body: z.object({
    version: machineRunningVersionSchema,
    platform: z.string().max(32),
    arch: z.string().max(32),
    hostname: z.string().max(253).optional(),
  }),
  response: z.object({
    machineId: z.uuid(),
    /** The machine's own bearer, shown this once. */
    token: z.string(),
  }),
};

export const machineJobSchema = {
  headers: authorization,
  params: command,
  response: z.object({ id: z.uuid() }).loose(),
};

/**
 * A short-lived credential for the forge a job's repository lives on. Forge
 * neutral: GitHub is one `provider` among others.
 */
export const machineGitTokenSchema = {
  headers: authorization,
  params: command,
  response: z.object({
    provider: z.string().max(32),
    host: z.string().max(253),
    username: z.string().max(100),
    token: z.string(),
    expiresAt: z.string().optional(),
    botName: z.string().max(100),
    botEmail: z.string().max(254),
    /** Environment variables the forge's own CLI reads, e.g. `GH_TOKEN`. */
    cliEnv: z.record(z.string(), z.string()),
  }),
};

/**
 * A command's answer, always uploaded as one multipart file.
 */
export const machineResultSchema = {
  headers: authorization,
  params: command,
  body: z.object({ file: z.file({ maxBytes: 1024 * 1024 }) }),
  response: z.object({ stored: z.boolean() }),
};

/**
 * The bytes a deploy runs. Read with `.fetch()`: the digest travels in the
 * `x-artifact-sha256` header, beside `content-length`.
 */
export const machineArtifactSchema = {
  headers: authorization,
  params: command,
  response: z.file(),
};

export const machineSecretsSchema = {
  headers: authorization,
  params: command,
  response: z.record(z.string(), z.string()),
};

export const machineAppSecretSchema = {
  headers: authorization,
  params: command,
  query: z.object({ value: z.string().max(8).optional() }),
  response: z.object({
    sha256: z.string().optional(),
    value: z.string().optional(),
  }),
};

export const machinePushAppSecretSchema = {
  headers: authorization,
  params: command,
  body: z.object({ value: z.string().min(1).max(5000) }),
  response: z.object({ stored: z.boolean(), replaced: z.boolean() }),
};

export const machineRegistriesSchema = {
  headers: authorization,
  params: command,
  response: z.array(
    z.object({
      host: z.string(),
      username: z.string(),
      password: z.string(),
    }),
  ),
};

export const machineOutcomeSchema = {
  headers: authorization,
  params: command,
  body: z.record(z.string(), z.any()),
  response: z.object({ stored: z.boolean() }),
};

/**
 * The machine API as `$client<MachineApi>` reads it. Each key is the
 * `$action`'s name in Lore, and the type is checked against the controllers
 * that serve it.
 */
export interface MachineApi {
  machineEnrol: ActionPrimitive<typeof machineEnrolSchema>;
  machineJob: ActionPrimitive<typeof machineJobSchema>;
  machineGitToken: ActionPrimitive<typeof machineGitTokenSchema>;
  machineResult: ActionPrimitive<typeof machineResultSchema>;
  machineArtifact: ActionPrimitive<typeof machineArtifactSchema>;
  machineSecrets: ActionPrimitive<typeof machineSecretsSchema>;
  machineAppSecret: ActionPrimitive<typeof machineAppSecretSchema>;
  machinePushAppSecret: ActionPrimitive<typeof machinePushAppSecretSchema>;
  machineRegistries: ActionPrimitive<typeof machineRegistriesSchema>;
  machineOutcome: ActionPrimitive<typeof machineOutcomeSchema>;
}
