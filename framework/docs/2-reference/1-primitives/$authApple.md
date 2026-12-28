# $authApple

## Import

```typescript
import { $authApple } from "alepha/server/auth";
```

## Overview

Already configured Apple authentication primitive.

Uses OpenID Connect (OIDC) to authenticate users via their Apple accounts.
Upon successful authentication, it links the Apple account to a user session.

Apple-specific behavior:

- `response_mode=form_post` (required by Apple when requesting `email`/`name`).
- Scope: `name email` (Apple does not support the standard `profile` scope).
- The user's name is only provided on the first authorization, as a `user`
  form field on the POST callback. The framework extracts it and injects
  `given_name` / `family_name` / `name` into the profile before linking.
  Subsequent logins only return `sub` and `email` in the ID token.
- `email_verified` and `is_private_email` are normalized from Apple's
  string ("true"/"false") representation to booleans.

- The refresh token is kept, encrypted, with the account's identity and
  revoked at Apple when the identity is removed or the account deleted, as
  Apple asks of an app that offers account deletion.

Client secret:
Apple's client secret is an ES256 JWT signed with your Apple private key,
which Apple accepts for up to 6 months. Give the key itself
(`APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`) and a secret is
signed for each request, so there is none to rotate. A secret signed ahead
of time still works, as `APPLE_CLIENT_SECRET`: sign-in stops the day it
expires. The key wins when both are set.

Apple redirects to an https domain only, never to localhost.

See: https://developer.apple.com/documentation/accountorganizationaldatasharing/creating-a-client-secret

Environment Variables:

- `APPLE_CLIENT_ID`: The Service ID obtained from the Apple Developer Console.
- `APPLE_TEAM_ID`: The 10-character ID of your Apple Developer team.
- `APPLE_KEY_ID`: The 10-character ID of the "Sign in with Apple" key.
- `APPLE_PRIVATE_KEY`: The contents of that key's `.p8` file. Line breaks may
  be written as `\n`.
- `APPLE_CLIENT_SECRET`: Instead of the three above, a signed ES256 JWT.
- `APPLE_NATIVE_CLIENT_IDS`: The bundle identifiers of your own apps that
  sign in with the iPhone's sheet, separated by commas. The App ID needs the
  "Sign in with Apple" capability, and the Services ID must be grouped with
  it, or Apple gives the same person two accounts.
