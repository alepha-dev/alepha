import { $module } from "alepha";
import { AlephaServerCookies } from "alepha/server/cookies";

import { $auth } from "./primitives/$auth.ts";
import { ServerAuthProvider } from "./providers/ServerAuthProvider.ts";
import { ServerAuthEmailCodeService } from "./services/ServerAuthEmailCodeService.ts";
import { ServerAuthIdTokenService } from "./services/ServerAuthIdTokenService.ts";
import { ServerAuthMfaService } from "./services/ServerAuthMfaService.ts";
import { ServerAuthOAuthService } from "./services/ServerAuthOAuthService.ts";
import { ServerAuthPasskeyService } from "./services/ServerAuthPasskeyService.ts";
import { ServerAuthTokenService } from "./services/ServerAuthTokenService.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./atoms/serverAuthOptions.ts";
export * from "./helpers/appleClientSecret.ts";
export * from "./helpers/safeRedirectPath.ts";
export * from "./index.shared.ts";
export * from "./primitives/$auth.ts";
export * from "./primitives/$authApple.ts";
export * from "./primitives/$authCredentials.ts";
export * from "./primitives/$authFacebook.ts";
export * from "./primitives/$authFranceConnect.ts";
export * from "./primitives/$authGithub.ts";
export * from "./primitives/$authGoogle.ts";
export * from "./primitives/$authMicrosoft.ts";
export * from "./providers/ServerAuthProvider.ts";
export * from "./services/BackchannelLogoutRegistry.ts";
export * from "./services/IdTokenRegistry.ts";
export * from "./services/SessionStore.ts";

// ---------------------------------------------------------------------------------------------------------------------

/**
 * OAuth2/OIDC authentication with social login providers.
 *
 * **Features:**
 * - OAuth authentication provider
 * - Username/password authentication
 * - Google OAuth integration
 * - GitHub OAuth integration
 * - Apple OAuth integration
 * - Facebook OAuth integration
 * - Microsoft Entra ID (Azure AD) integration
 * - France Connect integration
 * - Cookie-based, SSR-friendly authentication
 * - Token management and refresh
 *
 * @module alepha.server.auth
 */
export const AlephaServerAuth = $module({
  name: "alepha.server.auth",
  primitives: [$auth],
  services: [
    AlephaServerCookies,
    ServerAuthMfaService,
    ServerAuthTokenService,
    ServerAuthOAuthService,
    ServerAuthPasskeyService,
    ServerAuthEmailCodeService,
    ServerAuthIdTokenService,
    ServerAuthProvider,
  ],
});
