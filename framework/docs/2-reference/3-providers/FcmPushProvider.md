# FcmPushProvider

## Import

```typescript
import { FcmPushProvider } from "alepha/api/notifications";
```

## Overview

Firebase Cloud Messaging (FCM HTTP v1) push provider built exclusively on
Web Standard APIs (`crypto.subtle` + `fetch`), with zero Node/gRPC
dependencies so it runs identically on Cloudflare Workers (`workerd`),
Node.js, and Bun.
