# Audit Log

`$audit` records who did what, in a database table you can filter and search. A
service declares a type of event with the actions it allows, and logs them as they
happen. Retention, an admin API and a page in `@alepha/ui` come with it.

```typescript check
import { $audit } from "alepha/api/audits";
```

It needs an ORM connection, because every event is a row in the `audits` table.
Declaring a `$audit` registers the `AlephaApiAudits` module. Register it yourself
for the admin API in an app that declares no type of its own:

```typescript
import { AlephaApiAudits } from "alepha/api/audits";

alepha.with(AlephaApiAudits);
```

## Declaring a type

```typescript check
import { $audit } from "alepha/api/audits";

class OrderAudits {
  order = $audit({
    type: "order",
    description: "Order management events",
    actions: ["create", "cancel", "refund"],
  });

  async cancelled(orderId: string, reason: string) {
    await this.order.logSuccess("cancel", {
      resourceType: "order",
      resourceId: orderId,
      description: `Order cancelled: ${reason}`,
    });
  }

  async refundFailed(orderId: string, error: string) {
    await this.order.logFailure("refund", error, {
      resourceType: "order",
      resourceId: orderId,
    });
  }
}
```

| Option          | What it does                                                             |
| --------------- | ------------------------------------------------------------------------ |
| `type`          | The event type, such as `order`.                                         |
| `actions`       | The actions this type allows.                                            |
| `scope`         | Discovery tag grouping types for scoped filters, see [Scopes](#scopes).  |
| `description`   | What the type covers.                                                    |
| `retentionDays` | How long to keep this type, see [Retention](#retention).                 |
| `coalesce`      | Which actions merge into one row, see [Merging bursts](#merging-bursts). |

## Logging an event

| Method                                       | Records                                               |
| -------------------------------------------- | ----------------------------------------------------- |
| `.log(action, options)`                      | An event, with whatever `options` says.               |
| `.logSuccess(action, options)`               | A success.                                            |
| `.logFailure(action, errorMessage, options)` | A failure, with its message.                          |
| `.logMany(action, entries)`                  | The same action on several resources, one event each. |

For a bulk change, `.logMany` inserts the rows together, where a loop over `.log`
runs one query per row. Each entry takes the `options` of `.log`, and counts as a
success unless it says `success: false`. An empty list writes nothing. The
successes of an action that [merges bursts](#merging-bursts) are still written one
at a time.

```typescript
await this.order.logMany(
  "cancel",
  orderIds.map((id) => ({ resourceType: "order", resourceId: id })),
);
```

⚠️ An action the type does not declare throws. The admin filters are built from
that list, so a typo would otherwise be recorded and never found.

During a request, the event fills in what it can by itself, unless you pass it:

| Field                                 | From the request    |
| ------------------------------------- | ------------------- |
| `userId`, `userEmail`, `userRealm`    | The signed-in user. |
| `ipAddress`, `userAgent`, `requestId` | The request.        |

The user is one identity, never a mix of two. An event that names a user
(`userId`, `userEmail` or `userRealm`) is about that user: the request's user
completes it only when `userId` is the same account. An event that names nobody
takes the request's user, whole.

When something else acts with the user's rights (a bot, a service account, an
assistant), name it in `delegate`, as free text. The event stays the user's, and
says who did it for them. Nothing fills it for you.

`options` also takes `resourceType`, `resourceId`, `description` and `metadata`
(a JSON object). `description`, `errorMessage`, `ipAddress`, `userAgent` and `requestId`
are cut to fit their columns rather than failing the write.

**Severity** is `info`, `warning` or `critical`. Left out, it is `info` for a
success and `warning` for a failure.

## Scopes

An event belongs to one of two layers. An **app-layer** event, a sign-in for
instance, belongs to the deployment. A **scoped** event happened inside one tenant:

```typescript
await this.order.logSuccess("create", {
  scopeType: "shop",
  scopeId: shop.id,
  resourceType: "order",
  resourceId: order.id,
});
```

⚠️ Set `scopeType` and `scopeId` together. The indexes lead on the pair, and a
`scopeId` alone is missed by every query that names a `scopeType`.

When feature modules each declare their own `$audit` primitives, tag tenant-facing
types with `scope` so a tenant activity feed can discover its filter options
without enumerating every module's declarations by hand:

```typescript check
import { $audit } from "alepha/api/audits";

class ShopOrderAudits {
  order = $audit({
    type: "order",
    scope: "shop",
    actions: ["create", "cancel"],
  });
}
```

Pass `{ scope: "shop" }` to `auditService.getRegisteredTypes({ scope: "shop" })`
or `auditService.getDistinctActions({ scope: "shop" })` (or `?scope=shop` on
`/api/audits/types` and `/api/audits/actions`) to list only the types tagged
with that scope, keeping app-layer types such as `auth` and `user` out of a
tenant dropdown.

⚠️ `scope` on `$audit` is **discovery metadata only**: it never auto-stamps
`scopeType` on write. A type that logs both app-layer events (no `scopeId`) and
tenant-scoped events still writes unscoped rows when `scopeType` / `scopeId` are
omitted, and always passes both together when writing a scoped row.

## Merging bursts

Ten edits of one document in twenty minutes are ten true events and ten
near-identical rows. `coalesce` folds them into one row with a count:

```typescript check
import { $audit } from "alepha/api/audits";

class DocumentAudits {
  document = $audit({
    type: "document",
    actions: ["create", "update", "delete"],
    coalesce: { actions: ["update"], window: "5m" },
  });
}
```

- `actions` must be declared by the type, and `window` is `<n>s`, `<n>m` or `<n>h`.
  Anything else fails when the type registers, not at the first write.
- Events merge when their scope, type, action, user, delegate and resource are the
  same, so a bot's edit never merges into its user's.
- Failures never merge.
- The row keeps `eventCount`, and `updatedAt` holds when the last event landed.
  Every event counts, concurrent ones included. Their `metadata` is merged from
  the row each one read, so of two events landing together the later write's
  keys win.
- The window runs from the row's `createdAt`, not from its last event, so a long
  burst becomes several rows.

## Reading the log

`AuditService` answers from code:

| Method                        | Answers                                                   |
| ----------------------------- | --------------------------------------------------------- |
| `find(query)`                 | A filtered, paginated page.                               |
| `findByUser(userId)`          | One user's events.                                        |
| `findByResource(type, id)`    | One resource's events.                                    |
| `getById(id)`                 | One event.                                                |
| `getStats()`                  | Counts for a period.                                      |
| `getRegisteredTypes(filter?)` | Registered types in this process (optionally by `scope`). |
| `getDistinctActions(filter?)` | Declared `(type, action)` pairs (optionally by `scope`).  |

`find` filters on `type` and `action` (comma-separated for several), `severity`,
`scopeType`, `scopeId`, `layer` (`app` or `scoped`), `userId`, `delegate`,
`delegated` (`false` for what users did themselves), `userRealm`,
`resourceType`, `resourceId`, `success`, and a date range.

## The admin API

`AdminAuditController` serves the same reads under `/api/audits`, with `/stats`,
`/types`, `/actions` and `/filters`, plus a create and a delete.

| Permission           | Allows            |
| -------------------- | ----------------- |
| `admin:audit:read`   | Every read.       |
| `admin:audit:create` | Writing an entry. |
| `admin:audit:delete` | Deleting entries. |

`AdminAudits` in `@alepha/ui/admin` is the page on top of it.

## Retention

A daily job at 03:00 deletes what has outlived its window.

- **The default** is 90 days, from `retentionDays` on the `auditOptions` atom. `0`
  keeps every type without a window of its own.
- **`retentionDays` on a `$audit`** overrides it for that type. `0` keeps that type
  forever, whatever the default says.

The job reads these from the types registered in its own process. A type whose
class is not loaded there falls under the default.

```typescript check
import { $audit } from "alepha/api/audits";

class ComplianceAudits {
  compliance = $audit({
    type: "compliance",
    actions: ["export"],
    retentionDays: 730,
  });
}
```

## Built-in types

These modules declare their own types:

| Type               | Declared by             | Covers                                 | Active                               |
| ------------------ | ----------------------- | -------------------------------------- | ------------------------------------ |
| `auth`, `security` | `alepha/api/users`      | Sign-ins, tokens, MFA, blocked access. | With a `$realm`.                     |
| `user`             | `alepha/api/users`      | Accounts.                              | With a `$realm`.                     |
| `api-key`          | `alepha/api/keys`       | API keys.                              | With the module.                     |
| `webhook-endpoint` | `alepha/api/webhooks`   | Webhook endpoints.                     | With the module.                     |
| `parameter`        | `alepha/api/parameters` | Runtime parameter changes.             | With `alepha.with(ParameterAudits)`. |
