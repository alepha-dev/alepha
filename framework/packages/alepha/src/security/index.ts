import { $module } from "alepha";
import type { FetchOptions } from "alepha/server";

import { currentAuthorityAtom } from "./atoms/currentAuthorityAtom.ts";
import { currentResourceAtom } from "./atoms/currentResourceAtom.ts";
import { currentUserAtom } from "./atoms/currentUserAtom.ts";
import type { UserAccountToken } from "./interfaces/UserAccountToken.ts";
import { $issuer } from "./primitives/$issuer.ts";
import { $permission } from "./primitives/$permission.ts";
import { $role } from "./primitives/$role.ts";
import { EffectivePermissionsProvider } from "./providers/EffectivePermissionsProvider.ts";
import { JwtProvider } from "./providers/JwtProvider.ts";
import { OwnedResourceProvider } from "./providers/OwnedResourceProvider.ts";
import { ResourceGateMemoProvider } from "./providers/ResourceGateMemoProvider.ts";
import { SecurityProvider } from "./providers/SecurityProvider.ts";
import { SecurityRuntimeRules } from "./providers/SecurityRuntimeRules.ts";
import { ServerSecurityProvider } from "./providers/ServerSecurityProvider.ts";
import type { UserAccount } from "./schemas/userAccountInfoSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "alepha/crypto";
export * from "./atoms/currentAuthorityAtom.ts";
export * from "./atoms/currentResourceAtom.ts";
export * from "./atoms/currentUserAtom.ts";
export * from "./atoms/securityRulesOptions.ts";
export * from "./helpers/authorizedContext.ts";
export * from "./errors/InvalidCredentialsError.ts";
export * from "./errors/InvalidPermissionError.ts";
export * from "./errors/InvalidTokenError.ts";
export * from "./errors/InvalidWebhookSignatureError.ts";
export * from "./errors/RealmNotFoundError.ts";
export * from "./errors/SecurityError.ts";
export * from "./errors/WebAuthnError.ts";
export * from "./interfaces/IssuerResolver.ts";
export * from "./interfaces/OidcIssuerSource.ts";
export * from "./interfaces/UserAccountToken.ts";
export * from "./primitives/$basicAuth.ts";
export * from "./primitives/$issuer.ts";
export * from "./primitives/$owns.ts";
export * from "./primitives/$permission.ts";
export * from "./primitives/$role.ts";
export * from "./primitives/$secure.ts";
export * from "./primitives/$serviceAccount.ts";
export * from "./providers/AuthenticatorDataParser.ts";
export * from "./providers/Base64Url.ts";
export * from "./providers/CborDecoder.ts";
export * from "./providers/CoseKey.ts";
export * from "./providers/EffectivePermissionsProvider.ts";
export * from "./providers/JwtProvider.ts";
export * from "./providers/OwnedResourceProvider.ts";
export * from "./providers/PermissionRegistryProvider.ts";
export * from "./providers/ResourceGateMemoProvider.ts";
export * from "./providers/ResourceGrantsProvider.ts";
export * from "./providers/SecurityProvider.ts";
export * from "./providers/SecurityRuntimeRules.ts";
export * from "./providers/ServerSecurityProvider.ts";
export * from "./providers/WebhookSigner.ts";
export * from "./providers/WebAuthnVerifier.ts";
export * from "./providers/WebhookVerifier.ts";
export * from "./schemas/authenticationOptionsJsonSchema.ts";
export * from "./schemas/authenticationResponseJsonSchema.ts";
export * from "./schemas/permissionCatalogueSchema.ts";
export * from "./schemas/permissionSchema.ts";
export * from "./schemas/roleSchema.ts";
export * from "./schemas/registrationOptionsJsonSchema.ts";
export * from "./schemas/registrationResponseJsonSchema.ts";
export * from "./schemas/userAccountInfoSchema.ts";
export * from "./schemas/userCredentialSchema.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    "security:user:created": {
      realm: string;
      user: UserAccount;
    };
  }

  interface State {
    /**
     * Real (or fake) user account, used for internal actions.
     *
     * If you define this, you assume that all actions are executed by this user by default.
     * > To force a different user, you need to pass it explicitly in the options.
     */
    "alepha.security.system.user"?: UserAccountToken;

    /**
     * The current authenticated user.
     */
    "alepha.security.user"?: UserAccount;
  }
}

declare module "alepha/server" {
  interface ServerRequest<TConfig> {
    user?: UserAccountToken; // for all routes, user is maybe present
  }

  interface ServerActionRequest<TConfig> {
    /**
     * The authenticated user. Optional on its own: a `$action` whose `use`
     * lists `$secure`, `$owns` or `$ownsOrganization` receives it
     * non-optional, since those refuse an anonymous call.
     */
    user?: UserAccountToken;
  }

  interface ClientRequestOptions extends FetchOptions {
    /**
     * Forward user from the previous request.
     * If "system", use the system user.
     * If "context", use the user from the current context (e.g. request).
     *
     * @default "system" if provided, else "context" if available.
     */
    user?: UserAccountToken | "system" | "context";
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Complete authentication and authorization system with JWT, RBAC, and multi-issuer support.
 *
 * **Features:**
 * - JWT token issuer with role definitions, access and refresh tokens
 * - Multi-issuer support, JWKS and OIDC discovery for external issuers
 * - `$secure`: issuers, roles, permissions and guards on any handler
 * - `$owns`: resource-scoped authorization (owner, membership, grants)
 * - Roles and permissions as primitives, wildcards, ownership and excludes
 * - Permission scopes narrowing what a machine credential may do
 * - HTTP Basic Authentication
 * - Service-to-service authentication
 * - Webhook signing and verification
 * - WebAuthn (passkey) verification
 * - User profile extraction from JWT
 *
 * @module alepha.security
 */
export const AlephaSecurity = $module({
  name: "alepha.security",
  primitives: [$issuer, $role, $permission],
  atoms: [currentUserAtom, currentResourceAtom, currentAuthorityAtom],
  services: [
    SecurityProvider,
    SecurityRuntimeRules,
    EffectivePermissionsProvider,
    JwtProvider,
    ServerSecurityProvider,
    OwnedResourceProvider,
    ResourceGateMemoProvider,
  ],
});
