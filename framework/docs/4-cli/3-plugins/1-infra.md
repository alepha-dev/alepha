# Infra Plugin

Deploy your full-stack app to the cloud in one command. The infra plugin provisions databases, storage buckets, queues, pushes secrets, runs migrations, and deploys your code.

## Quick Start

Register the plugin in `alepha.config.ts` with the `infra()` helper:

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { cloudflare, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: cloudflare({ domain: "myapp.com" }),
      },
    }),
  ],
});
```

```bash
alepha deploy
```

Your app is live. Database created, worker deployed with its secrets.

## What It Does

Alepha introspects your application at build time. It scans for primitives - `$entity`, `$storage`, `$cache` - plus `$job` dispatch and registered cron jobs, and maps them to cloud resources on the target platform.

The deployment lifecycle runs in a fixed order:

```mermaid
flowchart LR
  A[authenticate] --> B[provision]
  B --> C[build]
  C --> D[migrate]
  D --> E[deploy]
  E --> F[secrets]
```

`alepha deploy` runs all six. `alepha infra deploy` runs only the first and the fifth, against a `dist/` that already exists. On Cloudflare the secrets travel inside the deploy upload, and on Bay with the deploy through `--secrets-file`, so the last step has nothing left to do on either.

Each step is handled by an **adapter**, and an environment names its adapter by calling the adapter's factory: `cloudflare()` (Workers, recommended) and `bay()` (self-hosted) ship with `alepha/cli/infra`. There is no list of adapter names to extend: an adapter is an import, so [writing your own](#writing-an-adapter) needs nothing from the framework.

`alepha infra` shows help without loading configuration. The commands are discoverable without a plugin; config-dependent operations require a nonempty explicit environment map. The former command roots are removed, with no aliases.

## Options

Common flags accepted by most subcommands:

| Flag              | Description                                  |
| ----------------- | -------------------------------------------- |
| `--env`, `-e`     | Target environment (default: `"production"`) |
| `--verbose`, `-v` | Enable detailed output                       |
| `--json`          | Machine-readable output                      |

## Configuration

Environment names are arbitrary explicit keys. The default is `production`; a project using only `prod` must set `default: "prod"`. Files `.env.<env>` and `.env.<env>.local` follow the selected key. No implicit environment or provider is created.

`infra()` accepts the following options:

| Option         | Type     | Default             | Description                                                                                     |
| -------------- | -------- | ------------------- | ----------------------------------------------------------------------------------------------- |
| `name`         | `string` | `package.json` name | The **app** name: one workspace is one app. Used as the prefix of every resource name.          |
| `project`      | `string` | -                   | The project the app belongs to. Set, it goes in front of the app name: `<project>-<app>-<env>`. |
| `default`      | `string` | `"production"`      | Default environment when `--env` is omitted.                                                    |
| `secrets`      | `object` | -                   | The secret key set: `keys` overrides it, `extra` adds to it - see [Secrets](#secrets).          |
| `environments` | `Record` | -                   | Named environments, each the result of an adapter factory: `cloudflare(...)`, `bay(...)`.       |

`--env` can only name a key of `environments`: anything else is refused before an adapter runs. Each environment's options are validated against its adapter's own schema when it is resolved, and a bad one is refused by environment name.

### `cloudflare()`

From `alepha/cli/infra`. Node only.

| Option         | Type                          | Description                                                                                                                                                                               |
| -------------- | ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `domain`       | `string`                      | Custom domain, attached as a Cloudflare Custom Domain. A plain host: a wildcard is refused. Omit to use `*.workers.dev`.                                                                  |
| `aliases`      | `string[]`                    | More hosts the same Worker answers on, each attached as its own Custom Domain beside `domain`. Plain hosts only, and only with a `domain`; `PUBLIC_URL` follows `domain`, never an alias. |
| `name`         | `string`                      | The name this environment's resources take instead of `<app>-<env>`. See [Resource Naming](#resource-naming).                                                                             |
| `services`     | `Array<{ binding, service }>` | Worker-to-worker service bindings, exposed on the runtime `env`.                                                                                                                          |
| `jurisdiction` | `"eu" \| "us" \| "fedramp"`   | Cloudflare data jurisdiction for R2 buckets, D1 databases, KV namespaces and queues. See [Jurisdictions](#jurisdictions).                                                                 |
| `accountId`    | `string`                      | Cloudflare account ID. Falls back to `CLOUDFLARE_ACCOUNT_ID`, then to the token's account when it is scoped to exactly one.                                                               |

### `bay()`

From `alepha/cli/infra`. Node only.

| Option     | Type              | Description                                                                                                                                                                                                                                                       |
| ---------- | ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `host`     | `string`          | **Required**, here or through `BAY_HOST`. SSH destination of the Bay server (an ssh alias works). `BAY_HOST` overrides it.                                                                                                                                        |
| `domain`   | `string`          | Domain Bay registers for the app, which answers ACME for it. A plain host.                                                                                                                                                                                        |
| `socket`   | `string`          | Absolute path of Bay's control socket, needed only for a Bay run in user mode by another account (a deploy user of the system Bay reaches `/run/bay/control.sock` with nothing set). `BAY_SOCKET` overrides it. See the [Bay guide](/docs/guides-deployment-bay). |
| `stack`    | `string`          | Bay stack the app is deployed into: redeploys only the service whose `x-lore: { app }` names it, in the stack environment named like this environment. `BAY_STACK` overrides it. See the [Bay guide](/docs/guides-deployment-bay).                                |
| `runtime`  | `"node" \| "bun"` | The runtime Bay runs the app on, `"node"` by default. `"bun"` builds and ships the `bun` slice, which Bay runs in its `oven/bun` image. Ignored for a static site.                                                                                                |
| `backup`   | `object`          | This app's backup policy on the Bay (schedule, `onDeploy`, retention, restore test), sent with each deploy as `--backup-policy`. Unknown keys are refused. See the [Bay guide](/docs/guides-deployment-bay#backups).                                              |
| `memory`   | `string`          | The app's memory limit, `<n>k`, `<n>m`, `<n>g` or `"default"` (Bay's own), applied with `bay apps harden` after every deploy. See the [Bay guide](/docs/guides-deployment-bay#configuration).                                                                     |
| `pids`     | `number`          | The app's process limit, 64 to 32768, applied with `bay apps harden` after every deploy. See the [Bay guide](/docs/guides-deployment-bay#configuration).                                                                                                          |
| `replicas` | `number`          | How many copies of the app Bay runs, 1 to 32, behind its domain. `BAY_REPLICAS` overrides it. See the [Bay guide](/docs/guides-deployment-bay#configuration).                                                                                                     |

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { bay, cloudflare, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      name: "myapp",
      environments: {
        production: cloudflare({ domain: "myapp.com", jurisdiction: "eu" }),
        staging: cloudflare({ domain: "staging.myapp.com" }),
        edge: bay({ host: "deploy@bay.example.com" }),
      },
    }),
  ],
});
```

Settings shared by several environments repeat per environment; a plain `const` holding them is the way to share them.

### Jurisdictions

`jurisdiction` keeps an environment's data inside one region: `eu`, `us` or `fedramp`. It applies to every resource the deploy creates: the D1 database, the R2 bucket, the KV namespace and the job queue with its dead-letter queue.

Cloudflare sets a jurisdiction when a resource is created and never changes it afterwards. So under a jurisdiction the KV namespace and the queues carry it in their names, as a suffix: `myapp-production-eu`, `myapp-production-eu-dlq`. A global namespace or queue of the unsuffixed name is never reused, and the first deploy under a jurisdiction creates fresh ones in it. Without a jurisdiction the names have no suffix, as before.

The global KV namespace or queue an environment used before it moved under a jurisdiction is not migrated or deleted: the deploy names it once, and its data stays where it was. Delete it by hand when nothing needs it. The bindings follow the new resources, so `env.<BINDING>` in app code does not change. D1 and R2 keep their names: they already took the jurisdiction at creation.

## Secrets

Runtime secrets reach the deployed app during `alepha deploy`: on Cloudflare as secret bindings of the Worker upload, on Bay through a file the deploy passes as `--secrets-file`, merged before the new release starts. The key set to push is resolved by precedence:

1. `infra().secrets.keys`: explicit override in `alepha.config.ts`.
2. Otherwise, the union of every key your app declares via `$env` (captured in `dist/manifest.json` at build time) and any keys in `.env.{env}.local`. If no readable manifest is available, the base env file supplies the allowlist instead; it is not unioned when the manifest exists.

Each key's value resolves from `.env.{env}` (then `.env.{env}.local`) first, then `process.env` - so CI can deliver secrets via the job environment with no `.env` file on the runner, while ambient runner variables (`PATH`, `GITHUB_*`, ...) can never leak.

```bash filename=.env.production
STRIPE_SECRET_KEY=sk_live_...
SENDGRID_API_KEY=SG...
```

Variables handled by platform bindings or build config (`DATABASE_URL`, `R2_BUCKET_NAME`, `HYPERDRIVE_ID`, ...), framework infra knobs (`LOG_LEVEL`, `SERVER_PORT`, `DEBUG`, ...), and `VITE_*` variables are filtered out automatically. `PUBLIC_URL` is defaulted at config import only in production mode, from the `production` key's domain, unless already set. This is independent of `--env` and of the configured default: set other environments' URLs explicitly.

### Secrets of a module registered under a condition

The manifest lists the `$env` keys of the modules the app registers at build time. A module registered only under a condition never declares its keys there, so the deploy does not push them:

```ts
// The SMTP provider only when the host configures one.
if (process.env.EMAIL_HOST) alepha.with(AlephaEmailSmtp);
```

`alepha deploy` and `alepha infra plan` warn when `.env.{env}` sets a key that nothing declares, naming the keys (never their values). Keys the target supplies itself, `VITE_*` keys, and the deploy tooling's own (`CLOUDFLARE_*`, `BAY_*`, `LORE_*`) are not reported. Add the keys the conditional module reads to `secrets.extra`: unlike `secrets.keys`, it adds to the declared keys rather than replacing them.

```ts filename=alepha.config.ts
infra({
  secrets: {
    extra: [
      "EMAIL_HOST",
      "EMAIL_PORT",
      "EMAIL_USER",
      "EMAIL_PASS",
      "EMAIL_FROM",
    ],
  },
  environments: { production: bay({ host: "deploy@myapp.example.app" }) },
});
```

## Resource Naming

All cloud resources follow a deterministic naming convention:

```txt
<app>-<env>
<project>-<app>-<env>   (with infra({ project }))
```

For an app named `acme` deployed to `production`:

| Resource     | Name              |
| ------------ | ----------------- |
| Worker       | `acme-production` |
| D1 Database  | `acme-production` |
| R2 Bucket    | `acme-production` |
| KV Namespace | `acme-production` |
| Queue        | `acme-production` |

Names are slugified - lowercase, alphanumeric and dashes, max 63 characters.

When several apps share one Cloudflare account, `project` keeps their names apart. With `infra({ project: "alepha", name: "docs" })`, the Worker is `alepha-docs-production`. It only prefixes names; nothing else reads it.

⚠️ Adding or removing `project` renames every resource of the app. The next `alepha deploy` provisions fresh ones under the new names, an empty database included, and leaves the old ones in place. Read `alepha infra plan` before the first `alepha deploy` after the change.

An environment's own `name` replaces the whole prefix, so one environment can go without the `-<env>` suffix. With `production: cloudflare({ name: "acme" })`, the Worker answers on `acme.<subdomain>.workers.dev`, and its D1 database, R2 bucket, KV namespace, queues and Hyperdrive are all named `acme`; a KV namespace or a queue under a jurisdiction keeps its suffix (`acme-eu`). The name is slugified like the rest, and two environments of the app that resolve to the same name are refused. `bay()` accepts `name` too and changes nothing: Bay keys an app by its name and environment.

⚠️ Setting `name` on an environment already deployed does not rename it. The next `alepha deploy` provisions fresh resources under the new name, an empty database included, and leaves the old ones in place. Read `alepha infra plan` first.

## Commands

### plan

Preview the deployment topology without touching anything. No authentication required.

```bash
alepha infra plan
alepha infra plan --env staging
alepha infra plan --json
```

Shows: project name, environments, detected resources, resource names, and secret count. Keys `.env.{env}` sets that no `$env` declares are named on stderr, and in `--json` as `undeclaredSecrets`, so stdout stays one JSON document.

### deploy (full lifecycle)

Full deployment pipeline. Runs all six lifecycle steps.

```bash
alepha deploy
alepha deploy --env staging
```

| Flag         | Description                                                                                                                                                                                                                                                                         |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--prebuilt` | Skip the Vite bundle steps; still call the adapter build step to refresh deployment configuration/bindings. Use when `dist/` was already produced upstream. Authentication, provisioning, migration, deployment and secret handling still run; this is not granular `infra deploy`. |

`--tag` no longer exists - it was removed with the artifact registry. A
programmatic caller of `orchestrator.up({ ... })` still passing `tag` needs to
drop it.

### down

Tear down all resources for an environment. Requires `--env`.

```bash
alepha infra down --env staging
```

Prompts for confirmation before deleting. Environments starting with `tmp-` skip the confirmation, and `--yes` (`-y`) skips it for non-interactive callers (CI).

### status

Inspect what is currently deployed. Alias: `alepha infra s`.

```bash
alepha infra status
alepha infra status --env staging
alepha infra status --json
```

Shows: workers (deployed/not deployed, version, date), databases, buckets, KV namespaces, queues, and secrets (pushed/missing).

### login / logout

Manage the deploy credential explicitly:

```bash
alepha infra login --env production            # opens the Wrangler OAuth flow; probes with a real API call
alepha infra login --env production --device   # device code instead of a browser redirect (SSH, containers)
alepha infra logout --env production
```

Cloudflare `login` is rarely needed - the first `alepha deploy` opens the same flow (see [Prerequisites](#prerequisites)) - but it's the command to reach for when you want to switch accounts or verify credentials without deploying.

Bay login probes SSH and control-socket access; logout refuses because it stores no token. External adapters define their own policy. Login and logout require an explicit `--env`.

### build

Calls the configured adapter's build step only. Cloudflare may query existing resource bindings and needs suitable credentials for those lookups. It does not provision missing resources. For a credential-free Worker artifact, use `alepha build --runtime workerd` instead.

```bash
alepha infra build --env production
```

### infra deploy (granular)

Authenticates, then calls the adapter's deploy step only. It skips the CLI's separate provision, build, migrate and secrets steps. Cloudflare requires a readable `dist/manifest.json` with a workerd slice, the generated Worker entry and `dist/wrangler.jsonc`. Bay requires a readable manifest with an entry for the environment's runtime (`node` by default, `bun` with `bay({ runtime: "bun" })`) or a static public directory. Missing or unsuitable artifacts fail before transport with build/full-deploy guidance. External adapters can use source context and are not forced to have local `dist/`.

`--json` is accepted here but currently ignored: the command prints the URL the adapter reports as a plain summary, never JSON. Root `alepha deploy --json` emits `status`, `project`, `env`, `urls` and an optional controlled `domain`.

This is a boundary on local orchestration, not remote behavior: Bay still packs/uploads and its host provisions resources and runs startup migrations. An external Lore adapter may still invoke remote latest-build and secret attachment behavior. Those policies are unchanged.

```bash
alepha infra deploy --env production
```

### db

Operations against the _deployed_ database. They live under `infra` (not core `alepha db`) because they need the environment config, adapter, and resource naming.

```bash
# Run database migrations on the deployed database
alepha infra db migrate --env production

# Pull the deployed database into a local snapshot (defaults to the dev DB path)
alepha infra db export --env production
alepha infra db export --output ./snapshot.db --keepSql

# Record the baseline migration as already applied on a deployed D1 database,
# without executing it (D1 only; --reset replaces an existing history)
alepha infra db baseline mark --env production
```

#### Placeholder blobs

An export copies rows, not objects. The file table arrives intact while the
blobs it names stay in remote storage, so a local dev server would answer 404
for every image it is asked to serve - once per row.

`db export` therefore writes a stand-in blob for each file row, into the
directory `LocalFileStorageProvider` reads. Images become a grey
`PLACEHOLDER` square in their own format, so they render rather than breaking;
other types get a minimal valid file. Existing blobs are never overwritten, so
anything uploaded locally survives a re-export.

This never runs against production: the files are written by the CLI, to disk,
at export time. Serving a stand-in when a blob is missing would need a
development-only guard, and a guard that fails open would hide real data loss.

```bash
alepha infra db export --env production --skipPlaceholders   # leave the blobs missing
```

Placeholders are also skipped when `--output` points somewhere other than the
dev database, since the storage directory only serves the dev server.

## Cloudflare Adapter

The Cloudflare adapter deploys your application as a [Cloudflare Worker](https://developers.cloudflare.com/workers/). It talks to the Cloudflare API for everything: provisioning, D1 migrations, and the Worker upload, secrets included. The Wrangler CLI is kept for the interactive login: `wrangler login` and `wrangler logout` behind `alepha infra login` and `alepha infra logout`, and `wrangler auth token` to read that login. A deploy never installs or runs it when `CLOUDFLARE_API_TOKEN` is set.

### Prerequisites

- A Cloudflare account
- `CLOUDFLARE_API_TOKEN` in CI, plus `CLOUDFLARE_ACCOUNT_ID` when the token reaches several accounts

Without a token, the first `alepha deploy` in a terminal opens the Wrangler OAuth flow in your browser, installing `wrangler` first if it is missing. The token is validated on every run (re-login is triggered automatically if it expired); account resolution is cached for 4 hours. Off a terminal, a missing token fails the run with a message naming `CLOUDFLARE_API_TOKEN` rather than waiting on a login no one can complete.

### Resource Mapping

Alepha detects primitives in your code and maps them to Cloudflare resources:

| Primitive                 | Cloudflare Resource | Condition                                                                                                                                                                                                      |
| ------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$entity` / `$repository` | D1 (SQLite)         | `DATABASE_URL` is absent or not Postgres                                                                                                                                                                       |
| `$entity` / `$repository` | Hyperdrive          | `DATABASE_URL` starts with `postgres:`                                                                                                                                                                         |
| `$storage`                | R2                  | Any `$storage` primitive detected                                                                                                                                                                              |
| `$cache`                  | KV                  | Any `$cache` _without_ an explicit `provider` (an explicit choice opts out of the platform default), unless the app registers `alepha/cache/database`                                                          |
| `$job`                    | Queue               | `JobQueueProvider` registered (via `AlephaApiJobsQueue`) - i.e. `$job` dispatch routed through a broker. There is no `$queue` primitive; `alepha/queue` is the transport `$job` sits on, never called directly |
| `$websocket` / `$room`    | Durable Objects     | Either primitive detected - the `ALEPHA_WEBSOCKET` binding and its migration are written into `wrangler.jsonc` at build time                                                                                   |
| `$analytics`              | Analytics Engine    | Any `$analytics` primitive detected - the dataset binding (`ANALYTICS`) is named `<project>-<env>` unless `CLOUDFLARE_ANALYTICS_DATASET` is set in `.env.{env}`                                                |
| Cron jobs                 | Cron Triggers       | Any cron expression registered (configured at build time, not provisioned)                                                                                                                                     |

D1, Hyperdrive, R2, KV, and Queue are provisioned via the Cloudflare REST API during the `provision` step. Cron triggers are written into `wrangler.jsonc` during the `build` step.

All provisioning is idempotent. If a resource already exists with the expected name, it is reused.

### Database: D1 vs Hyperdrive

The adapter chooses the database strategy based on `DATABASE_URL` in `.env.{env}`:

**D1 (default)** - If no `DATABASE_URL` is set, or it names no Postgres server (`postgres:` or `postgresql:`), the adapter provisions a Cloudflare D1 database (SQLite at the edge). Before applying, a deploy without `--prebuilt` runs `alepha db migrations check --mode <env>` (or `migrations create` when `migrations/sqlite/` does not exist yet), so a schema change with no migration fails the deploy. Migrations are then applied file by file through D1's import API, the transport `wrangler d1 execute --remote --file` uses, never in the shape of `wrangler d1 migrations apply`, whose transaction wrapper cascade-deletes child rows on a table rebuild (see the Migrations guide). The bookkeeping table stays `d1_migrations`, readable by wrangler.

**Hyperdrive** - If `DATABASE_URL` points to an external PostgreSQL database (`postgres://...` or `postgresql://...`), the adapter provisions a [Hyperdrive](https://developers.cloudflare.com/hyperdrive/) config instead. Hyperdrive pools the connections from Workers to your Postgres database; its query caching is turned off on every deploy, since it would serve a read made before the app's own write. The deploy applies `migrations/postgres/` to the server before the Worker ships, and sends the URL to Hyperdrive again each time, so a rotated password needs only a redeploy. The server needs a publicly trusted certificate on a DNS name: see [SQLite or Postgres](/docs/guides-persistence-sqlite-or-postgres#on-cloudflare).

```bash
# .env.production: D1 (no DATABASE_URL, or d1:// protocol)
# Nothing to set. D1 is created and wired automatically.

# .env.production: Hyperdrive (external Postgres)
DATABASE_URL=postgres://user:pass@db.example.com:5432/mydb?sslmode=require
```

### Build

The adapter runs `alepha build --runtime workerd` with environment variables injected from provisioned resources:

| Variable                       | Set When                                               |
| ------------------------------ | ------------------------------------------------------ |
| `DATABASE_URL`                 | D1 provisioned (format: `d1://name:id`)                |
| `HYPERDRIVE_ID`                | Hyperdrive provisioned                                 |
| `POSTGRES_SCHEMA`              | Hyperdrive, when set in `.env.{env}`                   |
| `R2_BUCKET_NAME`               | R2 provisioned                                         |
| `CLOUDFLARE_KV_NAME`           | KV provisioned                                         |
| `CLOUDFLARE_KV_ID`             | KV provisioned                                         |
| `CLOUDFLARE_QUEUE_NAME`        | Queue provisioned                                      |
| `CLOUDFLARE_ANALYTICS_DATASET` | `$analytics` detected (derived, see below)             |
| `CLOUDFLARE_DOMAIN`            | Domain configured                                      |
| `CLOUDFLARE_DOMAIN_ALIASES`    | `aliases` configured beside a domain (comma-separated) |
| `CLOUDFLARE_JURISDICTION`      | `jurisdiction` configured                              |
| `CLOUDFLARE_SERVICES`          | `services` configured (JSON)                           |

You do not set these manually. `CLOUDFLARE_ANALYTICS_DATASET` is the one the
adapter derives rather than provisions: whenever a `$analytics` primitive is
declared it emits an `analytics_engine_datasets` binding (bound as
`ANALYTICS`) named `<project>-<env>`, because Cloudflare creates the dataset
on the first data point and there is no id to pair with the name the way KV and
D1 need one. An explicit value in `.env.{env}` overrides the name, and is the
only way to get the binding for an app that writes to Workers Analytics Engine
without declaring `$analytics`.

That binding is **write-only** - `env.ANALYTICS.writeDataPoint({...})`, which
returns nothing and is not awaited. Reading the data back is a different
mechanism entirely: `POST /accounts/{account_id}/analytics_engine/sql` over
plain HTTP with a bearer token scoped _Account · Account Analytics · Read_. Note
that permission is **account-wide** - Cloudflare offers no per-dataset analytics
read scope - so think about where that token lives before putting it in a Worker
that also serves unauthenticated routes.

### Deploy

Uploads `dist/` through the Cloudflare API, read through the generated `dist/wrangler.jsonc`: modules, bindings, assets, Durable Object migrations, crons, the custom domain and queue consumers. No wrangler process runs. Returns the live Worker URL.

The secrets are `secret_text` bindings of that same upload, so the new version never runs against the previous secret set. A secret the upload does not name stays bound, as Cloudflare carries it over: one the environment stopped declaring, or one set by hand in the dashboard. Each of those is logged by name before the upload, never by value.

### Teardown

`alepha infra down` deletes resources in dependency order:

1. Queue consumers (the Worker is unbound from every queue it consumes, its own `queues.consumers` included; a queue Alepha did not create is kept)
2. Workers
3. Queues
4. KV namespaces
5. R2 buckets (non-empty buckets are wiped via S3 credentials first when available)
6. D1 databases / Hyperdrive configs

### Full Example

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";
import { cloudflare, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: cloudflare({
          domain: "myapp.com",
        }),
      },
    }),
  ],
});
```

```bash filename=.env.production
STRIPE_SECRET_KEY=sk_live_...
```

```bash
alepha deploy
```

This authenticates with Cloudflare, provisions D1 + R2 + KV + Queue (based on your code), builds for Cloudflare Workers, runs D1 migrations, and deploys the worker with `STRIPE_SECRET_KEY` bound as a secret.

### Temporary Environments

Prefix an environment name with `tmp-` to create a throwaway deployment. Teardown skips the confirmation prompt.

```typescript
environments: {
  production: cloudflare({ domain: "myapp.com" }),
  staging: cloudflare({ domain: "staging.myapp.com" }),
  "tmp-pr-42": cloudflare(),
}
```

```bash
alepha deploy --env tmp-pr-42
# ... test ...
alepha infra down --env tmp-pr-42   # no confirmation
```

## Writing an adapter

An adapter is a class extending `InfraAdapter<TOptions>`, with two statics: `id`, its display name in `plan` and `status`, and `options`, the schema its environment's options are validated against. It reads them from `ctx.options`.

```typescript check filename=src/ExampleAdapter.ts
import { $module, z } from "alepha";
import {
  type EnvironmentDescriptor,
  InfraAdapter,
  type InfraContext,
  type InfraState,
} from "alepha/cli/infra-lib";

export interface ExampleOptions {
  region: string;
}

export class ExampleAdapter extends InfraAdapter<ExampleOptions> {
  static readonly id = "example";
  static readonly options = z.object({ region: z.text() });

  async authenticate(ctx: InfraContext<ExampleOptions>): Promise<void> {
    // Implement this adapter's local and CI authentication policy.
  }

  async build(ctx: InfraContext<ExampleOptions>): Promise<void> {}

  async deploy(ctx: InfraContext<ExampleOptions>): Promise<string | undefined> {
    return `https://${ctx.project}.${ctx.options.region}.example.com`;
  }

  async inspect(): Promise<InfraState> {
    return {
      workers: [],
      databases: [],
      buckets: [],
      kvNamespaces: [],
      queues: [],
      secrets: [],
    };
  }

  async teardown(): Promise<void> {}
}

export const AlephaExampleAdapter = $module({
  name: "example.infra",
  services: [ExampleAdapter],
});

export const example = (
  options: ExampleOptions,
): EnvironmentDescriptor<ExampleOptions> => ({
  adapter: ExampleAdapter,
  options,
});
```

Three rules keep it a good citizen:

- **Its own `$module`, with no `$command`.** `infra()` registers each environment's adapter class when the config loads, which registers the module that declares it. A command declared in that module would appear in `alepha --help`.
- **The factory's declared return type is the generic `EnvironmentDescriptor`**, so a published `.d.ts` names neither the adapter class nor anything it injects.
- **Secrets ride the deploy.** The pipeline runs `deploy` then `secrets`, so an adapter pushes them inside `deploy()` and leaves `secrets()` empty, or the new build boots once without them. `resolveSecretKeySet` and `selectSecrets` from `alepha/cli/infra-lib` resolve the same key set every adapter uses.

Override `provision`, `migrate`, `login`, `logout` or `exportDb` when the target has one, and set `controlsDomain = false` when the adapter does not put the environment's domain into effect itself.

## Tips

**Start with `plan`.** Run `alepha infra plan` before your first deploy. It shows what will be created without touching anything.

**Use temporary environments for PRs.** Name them `tmp-pr-<number>` and they tear down without confirmation. Great for preview deployments.

**Keep secrets in `.env.production`.** The infra plugin reads them automatically. Don't commit this file.

**Check status after deploy.** Run `alepha infra status` to verify everything is live and secrets are pushed.

## Breaking migration from the platform API

This is a source-breaking rename with no legacy command aliases or import barrels. Update consumers before installing the new framework. The left column below intentionally documents the removed API.

<!-- docs-check-migration -->

| Before                                                                    | After                                                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------ |
| `alepha/cli/platform`                                                     | `alepha/cli/infra`                                           |
| `alepha/cli/platform-lib`                                                 | `alepha/cli/infra-lib`                                       |
| `platform(options)`                                                       | `infra(options)`                                             |
| `AlephaCliPlatformPlugin`                                                 | `AlephaCliInfraPlugin`                                       |
| `AlephaPlatformLibPlugin`                                                 | `AlephaInfraLibPlugin`                                       |
| `platformOptions`                                                         | `infraOptions`                                               |
| `PlatformOptions`                                                         | `InfraOptions`                                               |
| `PlatformAdapter`                                                         | `InfraAdapter`                                               |
| `PlatformAdapterClass`                                                    | `InfraAdapterClass`                                          |
| `PlatformContext`                                                         | `InfraContext`                                               |
| `PlatformState`                                                           | `InfraState`                                                 |
| `PlatformInspector`                                                       | `InfraInspector`                                             |
| `ResolvedPlatformConfig`                                                  | `ResolvedInfraConfig`                                        |
| `PlatformOrchestrator`                                                    | `InfraOrchestrator`                                          |
| `PlatformCacheProvider`                                                   | `InfraCacheProvider`                                         |
| `PlatformCommand`                                                         | `InfraCommand`                                               |
| `platformStatusWorkerSchema`                                              | `infraStatusWorkerSchema`                                    |
| `platformStatusResourceSchema`                                            | `infraStatusResourceSchema`                                  |
| `platformStatusSecretSchema`                                              | `infraStatusSecretSchema`                                    |
| `platformStatusSchema`                                                    | `infraStatusSchema`                                          |
| `PlatformStatusOutput`                                                    | `InfraStatusOutput`                                          |
| `platformPlanAppResourcesSchema`                                          | `infraPlanAppResourcesSchema`                                |
| `platformPlanAppSchema`                                                   | `infraPlanAppSchema`                                         |
| `platformPlanEnvironmentSchema`                                           | `infraPlanEnvironmentSchema`                                 |
| `platformPlanResourceSchema`                                              | `infraPlanResourceSchema`                                    |
| `platformPlanSchema`                                                      | `infraPlanSchema`                                            |
| `PlatformPlanOutput`                                                      | `InfraPlanOutput`                                            |
| `alepha.cli.platform`, `alepha.cli.platform-lib`                          | `alepha.cli.infra`, `alepha.cli.infra-lib`                   |
| `alepha platform up`, `alepha p up`                                       | `alepha deploy`                                              |
| `alepha platform`, `alepha p`                                             | `alepha infra` (help)                                        |
| `alepha platform plan`, `alepha p plan`                                   | `alepha infra plan`                                          |
| `alepha platform status`, `alepha p status`, `alepha p s`                 | `alepha infra status`, `alepha infra s`                      |
| `alepha platform auth login`, `alepha p auth login`                       | `alepha infra login --env <name>`                            |
| `alepha platform auth logout`, `alepha p auth logout`                     | `alepha infra logout --env <name>`                           |
| `alepha platform build`, `alepha p build`                                 | `alepha infra build`                                         |
| `alepha platform deploy`, `alepha p deploy`                               | `alepha infra deploy` (granular)                             |
| `alepha platform down`, `alepha p down`                                   | `alepha infra down --env <name>`                             |
| `alepha platform db ...`, `alepha p db ...`                               | `alepha infra db ...` (`migrate`, `export`, `baseline mark`) |
| `alepha platform secrets ...`, `alepha p secrets ...`, `alepha p sec ...` | removed: secrets ride the deploy                             |

The old `auth` and `up` groups do not exist under `infra`. Standalone `provision` and root `migrate` commands do not exist: provisioning belongs to full deployment, and deployed migrations use `infra db migrate`.

<!-- /docs-check-migration -->

Adapter factories (`cloudflare`, `bay` and external factories such as `lore`), `EnvironmentDescriptor`, `DetectedResources`, `ResourceState`, `WorkerState`, `SecretState`, `ExportDbOptions`, provider-specific types/classes and the remaining service names keep their names. Only their import path changes where relevant. The library stays command-free; its workerd export remains the same subset, without Node adapters, disk stores or the built-in factories. Node consumers use the Node entry; Worker deploy services use `WorkerCloudflareAdapter` and explicit descriptors.

Programmatic `InfraOrchestrator.up()`, `auth()` and `printUpSummary()` retain their method names and behavior. Adapter methods, JSON field names and adapter ids also stay unchanged. `name`, `project`, `default`, `secrets`, the explicit environment map and `.env.*` files preserve their meanings. Keep configured names to retain existing resources: the examples in this repository remain `alepha-docs-production`, `alepha-ui-production` and `alepha-shop-production`. The internal cache still uses `node_modules/.alepha/platform.json`; the rename does not invalidate its format or identity.

### Apps and adapters outside the framework

An app or an external adapter that imports the library, its config helper or its descriptor types replaces those imports and the renamed module, atom, classes and types using the table before upgrading. The `lore()` factory keeps its name, and Lore's remote build, secret and provisioning policies do not change. Bay's host protocol and behavior do not change either.
