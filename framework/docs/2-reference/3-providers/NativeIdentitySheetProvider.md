# NativeIdentitySheetProvider

## Import

```typescript
import { NativeIdentitySheetProvider } from "@alepha/capacitor/core";
```

## Overview

The sheets through this package's own plugin, `IdentitySheet`:

- Apple on iOS: `ASAuthorizationController`;
- Google on iOS: Google's flow for installed apps, in the system's
  authentication session (`ASWebAuthenticationSession`);
- Google on Android: Credential Manager, which needs Google services.
