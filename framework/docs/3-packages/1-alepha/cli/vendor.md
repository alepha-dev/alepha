# Alepha - Cli Vendor

## Installation

Part of the `alepha` package. Import from `alepha/cli/vendor`.

```bash
npm install alepha
```

## Overview

CLI plugin for vendoring Alepha packages into external projects.

Copies package source code from a git remote into the current project's
vendor directory (`.vendor/` by default). Useful for corporate projects that need a local
copy of Alepha for AI tooling, audits, documentation, or quick fixes.

Commands:

- `alepha vendor sync` - replace local packages with remote source
- `alepha vendor diff` - compare local packages against the last synced commit

Configuration in `alepha.config.ts`:

```typescript
import { vendor } from "alepha/cli/vendor";

export default defineConfig({
  plugins: [
    vendor({
      branch: "main",
      packages: ["alepha", "@alepha/payments-stripe"],
    }),
  ],
});
```

`tag` says what the project follows: `"latest"` (the default, the last
commit of `branch`), `"release"` (the newest release, never going
backwards) or one version such as `"1.9.0"`.
