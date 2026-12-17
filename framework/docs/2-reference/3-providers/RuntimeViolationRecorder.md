# RuntimeViolationRecorder

## Import

```typescript
import { RuntimeViolationRecorder } from "alepha";
```

## Overview

Records every runtime rule violation, for a spec to assert on.

Inject it before the app starts, run the scenario, then ask:

```ts
const violations = alepha.inject(RuntimeViolationRecorder);
await alepha.start();
await fetch(`${server.hostname}/api/report`);
const violation = violations.expectOne("db.repeated-query");
expect(violation.measured).toBe(12);
```
