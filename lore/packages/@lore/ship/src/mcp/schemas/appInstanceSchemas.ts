import {
  APP_NAME_MAX_LENGTH,
  appNameSchema,
  projectParamsSchema,
} from "@lore/core/schemas";
import { z } from "alepha";

import { appInstanceResourceSchema } from "../../api/schemas/appInstanceResourceSchema.ts";

/**
 * The charset both halves take, stated once.
 *
 * The bound is imported rather than restated: the server enforces
 * `appNameSchema` on the way in, and a description promising more than the
 * handler accepts costs the caller a 400 it cannot see coming.
 */
const APP_RULE = `A slug, not a title: lowercase letters, digits and interior hyphens only (\`^[a-z0-9]([a-z0-9-]*[a-z0-9])?$\`), at most ${APP_NAME_MAX_LENGTH} characters. Leading and trailing whitespace is trimmed and capitals are lowercased, so \`Acme\` is accepted and stored as \`acme\`; a space, an underscore or any other character is refused.`;

/**
 * One deployed copy of an app, as an agent sees it.
 *
 * The credential is summarised rather than carried: `tokenPrefix` is the only
 * part that survives creation, and it exists so a sigil can be named in
 * conversation without being usable.
 */
const appInstanceSchema = appInstanceResourceSchema.pick({
  id: true,
  projectId: true,
  app: true,
  env: true,
  url: true,
  sigil: true,
  machine: true,
  personaMode: true,
  siteGate: true,
  followTag: true,
  followDueAt: true,
  followError: true,
});

/**
 * A copy's site gate credential, opened (#Q4615): what a script sends as
 * `x-site-gate: <username>:<password>`. Only for a caller holding
 * `app:manage`, and only when asked.
 */
const siteGateCredentialSchema = z.object({
  username: z.string(),
  password: z.string(),
});

// -----------------------------------------------------------------------------
// app_instance_list
// -----------------------------------------------------------------------------

export const appInstanceListParamsSchema = projectParamsSchema;

export const appInstanceListResultSchema = z.object({
  instances: z.array(appInstanceSchema),
  apps: z
    .array(z.string())
    .describe(
      "The distinct app names in this project, from the rows above. Offer one of these before inventing a new name: there is no app entity, so `acem` beside `acme` is silently a second app that nothing complains about.",
    ),
});

// -----------------------------------------------------------------------------
// app_instance_get
// -----------------------------------------------------------------------------

export const appInstanceGetParamsSchema = projectParamsSchema.extend({
  app: appNameSchema.describe(`Which app. ${APP_RULE}`),
  env: appNameSchema.describe(`Which copy of it. ${APP_RULE}`),
  revealSiteGate: z
    .boolean()
    .optional()
    .describe(
      "Also answer the copy's site gate credential (`siteGateCredential`), when it is protected: what a script sends as `x-site-gate: <username>:<password>`. Needs `app:manage`. Agents reach a protected copy through `persona_signin_url` instead, with no password.",
    ),
});

export const appInstanceGetResultSchema = appInstanceSchema.extend({
  siteGateCredential: siteGateCredentialSchema.optional(),
});

// -----------------------------------------------------------------------------
// app_instance_create
// -----------------------------------------------------------------------------

export const appInstanceCreateParamsSchema = projectParamsSchema.extend({
  app: appNameSchema.describe(
    `Which app this is a copy of, e.g. \`acme\`. ${APP_RULE} Required, with no default: there is no app entity to look one up from.`,
  ),
  env: appNameSchema.describe(
    `Which copy, e.g. \`production\`, \`staging\`, \`east-production\`. ${APP_RULE} **Required, and deliberately without a default**: omitting it on an app that already has a \`production\` would either collide or silently make a second copy, and both are worse than being asked.`,
  ),
  url: z
    .string()
    .max(2048)
    .optional()
    .describe(
      "Where this copy lives, if you already know. Optional: the address is normally the host the app reports from once it has a sigil.",
    ),
  ephemeral: z
    .boolean()
    .optional()
    .describe(
      "This copy's data may be deleted with it. ⚠️ Settable ONLY here: there is no update for it, deliberately, because a flag that could be flipped later would be flipped on the copy somebody wants to tidy away - which is exactly the copy whose database matters. Declared at creation it is a claim about a copy that holds nothing yet. Default false, which means a destroy removes the Worker and never the D1 database or the R2 bucket. It permits, it does not schedule: nothing sweeps ephemeral copies.",
    ),
});

export const appInstanceCreateResultSchema = appInstanceSchema;

// -----------------------------------------------------------------------------
// app_instance_update
// -----------------------------------------------------------------------------

export const appInstanceUpdateParamsSchema = projectParamsSchema.extend({
  app: appNameSchema.describe("Which app the instance to change belongs to."),
  env: appNameSchema.describe("Which copy of it."),
  newApp: appNameSchema
    .optional()
    .describe(
      `Rename the app half. ${APP_RULE} Omit to leave it alone. Both halves are the URL, so renaming either moves the page.`,
    ),
  newEnv: appNameSchema
    .optional()
    .describe(
      `Rename the env half. ${APP_RULE} Omit to leave it alone. Renaming does NOT touch the deployed key: \`SIGIL_KEY\` carries the project slug, not these names, so nothing has to be redeployed or rotated.`,
    ),
  url: z
    .string()
    .max(2048)
    .optional()
    .describe(
      "Pin the address. The empty string CLEARS it and hands the answer back to the host the app reports from; omit the key to leave it alone.",
    ),
  accountId: z
    .uuid()
    .nullable()
    .optional()
    .describe(
      "Deploy this copy through an account: a Cloudflare account serving `deploy` in this project. Exclusive with `machineId`, setting one clears the other. A deployed Cloudflare copy moves only to an account for the same Cloudflare account. `null` clears it, omit to leave it alone.",
    ),
  machineId: z
    .uuid()
    .nullable()
    .optional()
    .describe(
      "Deploy this copy to a machine: one lent to this project (see `machine_list`). Exclusive with `accountId`, setting one clears the other; a copy that runs as a Cloudflare Worker is refused. `null` clears it, omit to leave it alone.",
    ),
  personaMode: z
    .enum(["off", "agents"])
    .optional()
    .describe(
      "Who may sign in as this copy's personas: `off` (nobody, the default), or `agents` (Lore's tickets: Open as, agents, the Playwright fixture). A deployed copy's login page never offers its personas. Lore redeploys a copy that has deployed on its own about a minute later; a copy never deployed carries it on its first deploy. `off` deletes the copy's persona key; turning it on again mints a new one.",
    ),
  confirmProduction: z
    .boolean()
    .optional()
    .describe(
      "Required, true, to turn a persona mode other than `off` on for an env named `production`.",
    ),
  followTag: z
    .string()
    .min(1)
    .max(100)
    .nullable()
    .optional()
    .describe(
      "The tag this copy follows, e.g. `latest`: every new build of the app pushed under it (with a build for the runtime the copy runs) is deployed here, about a minute after the push, as the member who pushed it, who needs `deploy:manage`. A burst of pushes gives one deploy of the newest build, and a deploy queued or running is never interrupted: the next one waits for it. Refused, the deploy is blocked and its reason is answered as `followError`. `null` stops following and drops a deploy still owed; the copy keeps what it runs.",
    ),
  siteGate: z
    .boolean()
    .optional()
    .describe(
      "Protect the app: `true` puts the whole copy behind HTTP basic auth (the site gate), `false` removes it. Lore redeploys the copy on its own about a minute later (a copy never deployed yet gets it with its first deploy). On Cloudflare the gate covers what the worker serves; bundles, images and prerendered pages stay public.",
    ),
  siteGateUsername: z
    .string()
    .max(64)
    .optional()
    .describe(
      "With `siteGate: true`: the username, the project slug by default.",
    ),
  siteGatePassword: z
    .string()
    .max(200)
    .optional()
    .describe(
      "With `siteGate: true`: the password, at least 10 characters. Omit it and Lore generates one, answered once in `siteGateCredential`.",
    ),
});

export const appInstanceUpdateResultSchema = appInstanceSchema.extend({
  siteGateCredential: siteGateCredentialSchema.optional(),
});

// -----------------------------------------------------------------------------
// app_instance_delete
// -----------------------------------------------------------------------------

export const appInstanceDeleteParamsSchema = projectParamsSchema.extend({
  app: appNameSchema.describe("Which app the instance to remove belongs to."),
  env: appNameSchema.describe("Which copy of it."),
});

export const appInstanceDeleteResultSchema = z.object({ ok: z.boolean() });

// -----------------------------------------------------------------------------
// app_move
// -----------------------------------------------------------------------------

export const appMoveParamsSchema = projectParamsSchema.extend({
  app: appNameSchema.describe("Which app: every copy of it moves."),
  to: z
    .text({ maxLength: 100 })
    .describe("The project that gets it, by slug or id."),
});
