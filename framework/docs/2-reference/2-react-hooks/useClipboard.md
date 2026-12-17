# useClipboard

## Import

```typescript
import { useClipboard } from "@alepha/ui";
```

## Overview

Copy text to the system clipboard with timed visual feedback, per-key state
for multi-row surfaces, unmount timer cleanup, and opt-in toast messages.

`copy()` never rejects: on an insecure context or a denied permission it
resolves `false` and raises an error toast only when `errorMessage` is set.
Success feedback (`copied` and `copiedMessage`) is only shown once the
clipboard write has actually resolved.
