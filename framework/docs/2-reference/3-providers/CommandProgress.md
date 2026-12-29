# CommandProgress

## Import

```typescript
import { CommandProgress } from "alepha/command";
```

## Overview

Reports a command's steps to the file `ALEPHA_PROGRESS_FILE` names, one
JSON object per line, for a program that shows the run while it goes on.

Only a command declared with `progress: true` is reported. Without the
variable nothing is written, and a write that fails is dropped: a report
never fails the command it describes.

Two kinds of line:

- `steps`: every step with its state, written when one starts or ends. Each
  line replaces the previous one, so a reader may skip any of them.
- `output`: the last lines a running step printed.
