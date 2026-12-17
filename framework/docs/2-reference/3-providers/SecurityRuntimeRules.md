# SecurityRuntimeRules

## Import

```typescript
import { SecurityRuntimeRules } from "alepha/security";
```

## Overview

Judges `security.open-write` (`alepha.security.rules.options`): flags any
mutating HTTP route (`POST`, `PUT`, `PATCH`, `DELETE`) executing a
repository write (including repository statements inside `atomicBatch` /
Cloudflare D1) without an active authorization overlay from `$secure`,
`$basicAuth`, or `withAuthorizedContext`.

Lives in `alepha/security` (registered by `AlephaSecurity`) so applications
without security never emit open-write violations.
