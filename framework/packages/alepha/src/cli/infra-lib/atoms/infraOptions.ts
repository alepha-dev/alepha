import { $atom, type Infer, z } from "alepha";

import type { EnvironmentDescriptor } from "../adapters/InfraAdapter.ts";

/**
 * Infra deployment configuration atom.
 *
 * Set by the `infra()` plugin of `alepha.config.ts`.
 * Read by `InfraCommand` to resolve environments and adapters.
 */
export const infraOptions = $atom({
  name: "alepha.cli.infra.options",
  description: "Infra deployment configuration",
  schema: z
    .object({
      /**
       * The APP name: one workspace is one app, and every resource an adapter
       * names derives from it. Defaults to the workspace package.json "name".
       */
      name: z.text().optional(),

      /**
       * The project the app belongs to, when several apps share one account.
       *
       * Set, every resource is named `<project>-<app>-<env>`
       * (`alepha-docs-production`); unset, `<app>-<env>`. It only prefixes
       * names: there is no project resource, and nothing else reads it.
       *
       * ⚠️ Adding or removing it renames every resource of the app. The next
       * `up` provisions fresh ones under the new names (an empty database
       * included) and leaves the old ones behind, so read `alepha infra
       * plan` first.
       */
      project: z.text().optional(),

      /**
       * Default environment when --env is omitted.
       *
       * @default "production"
       */
      default: z.text().optional(),

      /**
       * Which keys a deploy pushes as the app's secrets.
       */
      secrets: z
        .object({
          /**
           * Explicit override of the worker secret-key allowlist.
           *
           * By default the deploy uses the build manifest's `secrets` and
           * `variables` lists (every key the app declares via `$env`, captured
           * at build time) as the allowlist, resolving each value from
           * `.env.<env>[.local]` first, then `process.env`. This lets CI
           * deliver secrets via the job environment (no `.env` file on the
           * runner) while only ever pushing declared keys  -  ambient runner
           * vars (PATH, GITHUB_*, …) can never leak.
           *
           * Set `keys` to override that auto-detected list (e.g. to narrow it,
           * or to add a key read via `process.env` rather than `$env`). When
           * neither this nor a manifest is present, the `.env.<env>` file is
           * itself the allowlist (legacy fallback).
           */
          keys: z.array(z.text()).optional(),

          /**
           * Keys to push on top of the allowlist, never in place of it.
           *
           * For a module the app registers only under a condition
           * (`AlephaEmailSmtp` when `EMAIL_HOST` is set): the build manifest
           * is collected from the modules registered at build time, so it
           * never declares that module's keys, and the deploy would not push
           * them. `alepha deploy` and `alepha infra plan` warn about such
           * keys, naming them, when `.env.<env>` sets them.
           *
           * Unlike `keys`, this adds to the auto-detected list.
           *
           * @example ["EMAIL_HOST", "EMAIL_PORT", "EMAIL_USER", "EMAIL_PASS"]
           */
          extra: z.array(z.text()).optional(),
        })
        .optional(),

      /**
       * Named environments, each a descriptor returned by an adapter factory:
       * `cloudflare({ domain })`, `bay({ host })`, or a third party's own
       * (`lore()` from `@alepha/lore/cli`).
       *
       * The factory is how an environment names its adapter, so there is no
       * closed list of names to extend: an adapter is an import. `infra()`
       * registers each descriptor's adapter class when the config loads, which
       * is also what brings that adapter's module and services along.
       */
      environments: z.record(
        z.text({
          description:
            "Environment name (e.g. 'production', 'staging', 'preview'). Used in resource naming and selected via --env.",
        }),
        z.custom<EnvironmentDescriptor>(
          (value) =>
            typeof value === "object" &&
            value !== null &&
            typeof (value as { adapter?: unknown }).adapter === "function",
          {
            message:
              'An environment is a descriptor from an adapter factory, e.g. `cloudflare({ domain })` or `bay({ host })`. The `adapter: "..."` string form is gone.',
          },
        ),
      ),
    })
    .optional(),
  serverOnly: true,
});

/**
 * Type for infra options.
 */
export type InfraOptions = Infer<typeof infraOptions.schema>;
