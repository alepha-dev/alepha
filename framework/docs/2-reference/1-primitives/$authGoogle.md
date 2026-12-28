# $authGoogle

## Import

```typescript
import { $authGoogle } from "alepha/server/auth";
```

## Overview

Already configured Google authentication primitive.

Uses OpenID Connect (OIDC) to authenticate users via their Google accounts.
Upon successful authentication, it links the Google account to a user session.

Environment Variables:

- `GOOGLE_CLIENT_ID`: The client ID obtained from the Google Developer Console.
- `GOOGLE_CLIENT_SECRET`: The client secret obtained from the Google Developer Console.
- `GOOGLE_NATIVE_CLIENT_IDS`: The client IDs of your own iOS and Android apps
  that sign in with the phone's sheet, separated by commas.
