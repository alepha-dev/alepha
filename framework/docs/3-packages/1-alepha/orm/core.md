# Alepha - Orm

## Installation

Part of the `alepha` package. Import from `alepha/orm`.

```bash
npm install alepha
```

## Overview

Type-safe data layer over Drizzle ORM.

**Features:**

- `$entity` schema definitions with Zod + `db` column helpers
- `Repository` CRUD, pagination, joins, and optimistic locking
- Introspection-based dev schema sync, file-based production migrations
- SQLite by default, Postgres when `DATABASE_URL` says so: `postgres://`
  or `postgresql://` on Node and Bun, `hyperdrive://` on Cloudflare
  Workers, `d1://` for Cloudflare D1. The Postgres drivers are loaded on
  connect, so a SQLite app never evaluates them.

## API Reference

### Primitives

- [`$entity`](/docs/reference-primitives-$entity) - Creates a database entity primitive that defines table structure using Zod schemas.
- [`$relations`](/docs/reference-primitives-$relations) - Declares how entities relate to one another.
- [`$repositories`](/docs/reference-primitives-$repositories) - One relation-aware repository per entity, in a single binding.
- [`$repository`](/docs/reference-primitives-$repository) - Get the repository for the given entity.
- [`$sequence`](/docs/reference-primitives-$sequence) - Declare a portable, scoped numeric sequence.
- [`$transactional`](/docs/reference-primitives-$transactional) - Middleware that wraps handler execution in a database transaction.

### Providers

- [`DbCacheProvider`](/docs/reference-providers-dbcacheprovider) - Database query cache using a simple in-memory Map.
- [`OrmRuntimeRules`](/docs/reference-providers-ormruntimerules) - The database's runtime rules (`alepha.orm.rules.options`):
- [`SequenceProvider`](/docs/reference-providers-sequenceprovider) - Portable, scoped numeric sequence provider - works identically on Postgres,
- [`SqlExpressionProvider`](/docs/reference-providers-sqlexpressionprovider) - Dialect-neutral SQL expression builder.

### Environment Variables

Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.

| Variable                  | Type    | Default | Description                                                                                                                   |
| ------------------------- | ------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_MAX_PARAMETERS` | integer | -       |                                                                                                                               |
| `DATABASE_SYNC`           | boolean | -       |                                                                                                                               |
| `DATABASE_TEST_DIALECT`   | enum    | -       |                                                                                                                               |
| `DATABASE_TIMEOUT`        | number  | -       | Milliseconds a query may take before it fails with DbTimeoutError. 0 disables. Defaults to 5000 on serverless, off elsewhere. |
| `DATABASE_TIMEOUT_SCOPE`  | enum    | -       | Whether DATABASE_TIMEOUT governs every statement ('all', default) or only reads ('reads').                                    |
| `DATABASE_TRANSACTIONS`   | boolean | -       |                                                                                                                               |
| `DATABASE_URL`            | text    | -       |                                                                                                                               |
