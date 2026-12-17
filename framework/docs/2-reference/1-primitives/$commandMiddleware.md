# $commandMiddleware

## Import

```typescript
import { $commandMiddleware } from "alepha/command";
```

## Overview

Applies middleware functions (such as CLI-wide error translation or context
scoping) to every `$command` executed by `CliProvider`, both through
the CLI entry point and through `CliProvider.run()`.

## Options

| Option    | Type                    | Required | Description                                      |
| --------- | ----------------------- | -------- | ------------------------------------------------ |
| `use`     | `readonly Middleware[]` | Yes      | Middleware functions wrapping command execution. |
| `exclude` | `string[]`              | No       | Command names or paths (e.g                      |
