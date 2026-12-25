# Db Command

Manage your database schema from the CLI. The `db` command generates migrations from your `$entity` definitions, checks for drift, applies migrations, and opens a database browser - all powered by the embedded drizzle-kit.

## Quick Start

```bash
# After changing an $entity schema
alepha db migrations create

# Apply pending migrations
alepha db migrations apply
```

An app keeps two folders, `migrations/sqlite/` and `migrations/postgres/`, or the one `db.dialects` lists in `alepha.config.ts` (`db: { dialects: ["sqlite"] }`). `migrations create`, `migrations check` and `baseline create` act on every kept folder, whatever `DATABASE_URL` says, and `--provider sqlite` or `--provider postgres` narrows them to one (a dialect `db.dialects` leaves out is refused); `apply`, `push` and `studio` act on the database `DATABASE_URL` names.

## Common Flags

Every subcommand except `migrations apply` accepts:

| Flag         | Description                                                                                                      |
| ------------ | ---------------------------------------------------------------------------------------------------------------- |
| `--provider` | Target a single database provider by name (e.g. `postgres`, `sqlite`). Default: all providers with repositories. |

Every subcommand except `doctor` also takes `--mode` (`-m`), which loads `.env.<mode>` and `.env.<mode>.local` on top of `.env`. That is how a deploy runs `alepha db migrations apply --mode production` against the database `.env.production` names.

## Commands

### migrations check

Compare the last migration snapshot against your current `$entity` schemas, and read the migration files themselves.

```bash
alepha db migrations check
```

It fails (exit code 1) for any of four reasons:

| Reason                                                                                                                        | What settles it                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The schema has drifted: the check prints the SQL statements a new migration would contain                                     | `alepha db migrations create`                                                                                                                          |
| The app keeps both dialects, and one folder has no migration while the other has some                                         | `alepha db baseline create --provider <name>`, or list only the other dialect in `db.dialects` if the app never runs this one                          |
| The app keeps both dialects, and a custom migration (`migrations create --custom`) has SQL in one folder and not in the other | Write the other dialect's SQL in its twin, or say in either file why it needs none: `-- alepha-sqlite-only: <why>` or `-- alepha-postgres-only: <why>` |
| A migration holds a `DROP TABLE`, which on Cloudflare D1 silently wipes the child rows that cascade from it                   | If the drop is intended, `-- alepha-allow-drop-table: <why>` on the line above it. One marker excuses one statement                                    |

A marker without a reason after the colon does not count. The custom migrations are compared only when the check covers both folders, so not with `--provider`.

Every reason is reported across **all** providers before failing, so a clean Postgres never masks a drifted SQLite migration set. This is the check that `alepha verify` always runs - it returns cleanly when the app has no database.

Alias: `alepha db m check`.

### migrations create

Generate migration files from the current schema.

```bash
alepha db migrations create
alepha db migrations create --name add-user-avatar
alepha db migrations create --custom          # empty migration for hand-written SQL
```

| Flag       | Description                                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--name`   | Name for the generated migration file                                                                                                                                                                                                       |
| `--custom` | Generate an empty migration file for custom SQL (data migrations, manual adjustments)                                                                                                                                                       |
| `--hints`  | JSON array of drizzle-kit hints resolving ambiguous diffs (rename-vs-create). When a hint is required, drizzle-kit exits with code 2 and prints the exact JSON to pass - without it, a table rename becomes CREATE+DROP, which is data loss |

### migrations apply

Apply pending migrations to the database. Boots your app in production mode with `MIGRATE=true`, so migrations run through the same code path as a deployed app.

```bash
alepha db migrations apply
```

For a _deployed_ database (Cloudflare D1, Hyperdrive), use `alepha infra db migrate` instead - it resolves the environment, adapter, and resource naming.

### push

Push schema changes directly to the database, skipping migration files. Useful for rapid prototyping - not for production databases.

```bash
alepha db push
alepha db push --dry-run     # preview the SQL without executing
```

`--dry-run` prints every statement that would run and warns loudly when a change would cause data loss.

### baseline

Collapse a long migration history into a single baseline migration.

```bash
# Archive existing migrations into .archive/ and generate one baseline migration
alepha db baseline create

# On a database that already has the schema: record the baseline as applied
# without executing it
alepha db baseline mark
```

`baseline create` moves the existing migration files into `migrations/<provider>/.archive/` and generates a fresh `baseline` migration from the current schema. Databases that already ran the old history then use `baseline mark` so the new baseline is bookkept as applied rather than re-executed.

> **Cloudflare D1**
>
> `alepha db baseline mark` does not support D1 - its deploy path uses wrangler's filename-based bookkeeping table. Use `alepha infra db baseline mark` instead.

### studio

Launch [Drizzle Studio](https://orm.drizzle.team/drizzle-studio/overview), a browser UI for inspecting and editing your database.

```bash
alepha db studio
```

### doctor

Report SQLite rows whose stored type disagrees with their column's declared type.

```bash
alepha db doctor
alepha db doctor --print     # print the audit statements instead of running them
```

`migrations check` compares the schema to the entities and never reads a row. `doctor` is the other half: a SQLite table that is not `STRICT` stores a wrong-typed value verbatim, and one text row in an integer column sorts ahead of the whole table. It exits non-zero when a column holds values of the wrong storage class, naming each one. Postgres rejects a wrong-typed value on write, so it is skipped, and an app with no database has nothing to audit.

`--print` emits the statements for a database this machine cannot reach, to run with `wrangler d1 execute --remote --command`.

## Local vs Deployed

The `alepha db` commands operate on the database your app connects to locally (`DATABASE_URL`, or the default dev SQLite database). Operations against a _deployed_ database live under the [infra plugin](/docs/cli-plugins-infra):

| Local                        | Deployed                                                        |
| ---------------------------- | --------------------------------------------------------------- |
| `alepha db migrations apply` | `alepha infra db migrate`                                       |
| `alepha db baseline mark`    | `alepha infra db baseline mark`                                 |
| -                            | `alepha infra db export` (pull remote DB into a local snapshot) |

## Workflow

The migration-file workflow keeps your schema history in git:

```bash
# 1. Edit an $entity schema
# 2. Generate the migration
alepha db migrations create --name add-avatar

# 3. Inspect the generated SQL, then apply locally
alepha db migrations apply

# 4. Commit the migration files with the schema change
```

`alepha verify` runs `db migrations check` automatically, so forgotten migrations fail CI instead of failing in production.

## Tips

**Always inspect generated migrations.** Auto-generated SQL is usually right, but destructive statements (`DROP TABLE`, column type changes) deserve a human read before they reach a real database.

**Use `push --dry-run` to understand drift.** It shows exactly what SQL would reconcile your database with the schema, without running anything.

**Baseline before v1, not after.** Collapsing history is easiest while you control every environment that runs migrations.
