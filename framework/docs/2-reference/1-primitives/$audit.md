# $audit

## Import

```typescript
import { $audit } from "alepha/api/audits";
```

## Overview

Create an audit type primitive.

## Options

| Option          | Type                   | Required | Description                                                                                                                                                                                                                                                                                    |
| --------------- | ---------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `type`          | `string`               | Yes      | Unique audit type identifier (e.g., "auth", "payment", "order").                                                                                                                                                                                                                               |
| `description`   | `string`               | No       | Human-readable description of this audit type.                                                                                                                                                                                                                                                 |
| `actions`       | `string[]`             | Yes      | List of allowed actions for this audit type.                                                                                                                                                                                                                                                   |
| `scope`         | `string`               | No       | Discovery metadata grouping this audit type under a named scope (for example `"project"` or `"workspace"`), so tenant-level feeds can ask `AuditService.getRegisteredTypes({ scope })` or `AuditService.getDistinctActions({ scope })` without enumerating every module's declarations by hand |
| `retentionDays` | `number`               | No       | Number of days entries of this audit type are retained before the periodic cleanup job deletes them                                                                                                                                                                                            |
| `coalesce`      | `AuditCoalesceOptions` | No       | Merge a burst of identical events into one row carrying a count, instead of writing one row per event                                                                                                                                                                                          |

## Examples

```ts
class OrderAudits {
  audit = $audit({
    type: "order",
    description: "Order management events",
    actions: ["create", "update", "cancel", "fulfill", "ship"],
  });
}
```
