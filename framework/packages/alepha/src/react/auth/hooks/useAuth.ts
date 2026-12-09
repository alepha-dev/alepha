import { useAlepha, useStore } from "alepha/react";
import { currentUserAtom } from "alepha/security";
import { LinkProvider } from "alepha/server/links";
import { useMemo } from "react";

import { ReactAuth } from "../services/ReactAuth.ts";

/**
 * Reads the current user and exposes `login()` / `logout()`.
 *
 * `user` comes from the shared `currentUserAtom`, so every component using
 * this hook re-renders together on sign-in and sign-out. The type parameter
 * names your realm's auth providers, making `login("google")` type-safe.
 *
 * @example
 * ```typescript
 * const { user, login, logout } = useAuth();
 * if (!user) {
 *   await login("credentials", { username, password });
 * }
 * ```
 */
export const useAuth = <T extends object = any>() => {
  const alepha = useAlepha();
  const [user] = useStore(currentUserAtom);

  // Built once per container, so a consumer may list any of them in a
  // dependency array. `ReactAuth` is resolved at call time, not here.
  const methods = useMemo(
    () => ({
      logout: () => alepha.inject(ReactAuth).logout(),
      login: async (
        provider: keyof T,
        options: {
          username?: string;
          password?: string;
          redirect?: string;
          realm?: string;
          [extra: string]: any;
        } = {},
      ) => {
        await alepha.inject(ReactAuth).login(provider as string, options);
      },
      /**
       * Clear a second-factor challenge that `login()` refused with, and
       * finish signing in.
       *
       * @example
       * ```typescript
       * try {
       *   await login("credentials", { username, password });
       * } catch (error) {
       *   if (error instanceof MfaRequiredError) {
       *     await loginMfa(error.data.challenge, code);
       *   }
       * }
       * ```
       */
      loginMfa: async (challenge: string, code: string) => {
        await alepha.inject(ReactAuth).loginMfa(challenge, code);
      },
      /**
       * Sign in with a passkey, or clear a pending second factor with one by
       * passing its `challenge`. Resolves `undefined` when the user dismissed
       * the prompt.
       */
      loginPasskey: (
        options: {
          challenge?: string;
          mediation?: CredentialMediationRequirement;
          signal?: AbortSignal;
          realm?: string;
        } = {},
      ) => alepha.inject(ReactAuth).loginPasskey(options),
      /**
       * The first step of the email-first page: what comes next for this
       * identifier (`password`, `code`, already sent, or `unknown`), and the
       * methods the person may switch to.
       */
      startSignIn: (
        identifier: string,
        options: { captchaToken?: string; realm?: string } = {},
      ) => alepha.inject(ReactAuth).startSignIn(identifier, options),
      /**
       * Start a sign-in by email code: a code is mailed to `email`, and the
       * answer says how long it lives and when another may be asked for.
       */
      sendSignInCode: (
        email: string,
        options: { captchaToken?: string; realm?: string } = {},
      ) => alepha.inject(ReactAuth).sendSignInCode(email, options),
      /**
       * Send the code of a started sign-in again.
       */
      resendSignInCode: (options: { realm?: string } = {}) =>
        alepha.inject(ReactAuth).resendSignInCode(options),
      /**
       * Finish a sign-in by email code. Rejects with an `MfaRequiredError`
       * when the account owes a TOTP.
       */
      loginCode: async (code: string, options: { realm?: string } = {}) => {
        await alepha.inject(ReactAuth).loginCode(code, options);
      },
      /**
       * Finish a sign-up by email code with the profile the realm asked
       * for (`ProfileRequiredError`), or nothing to skip optional names.
       */
      completeCodeSignUp: async (
        profile: { username?: string; firstName?: string; lastName?: string },
        options: { realm?: string } = {},
      ) => {
        await alepha.inject(ReactAuth).completeCodeSignUp(profile, options);
      },
      /**
       * Send an out-of-band code again. Does nothing useful for a factor whose
       * code is generated on the user's own device.
       */
      resendMfaCode: async (challenge: string) => {
        return alepha.inject(ReactAuth).resendMfaCode(challenge);
      },
      /**
       * UI permission check: does the current user hold this permission?
       * Supports exact and wildcard names (e.g. `"admin:*"`, `"admin:user:read"`).
       *
       * UI affordance only (show/hide/disable). Real access control is enforced
       * server-side via `$secure` on the route/action.
       */
      has: (permission: string): boolean => {
        return alepha.inject(LinkProvider).can(permission);
      },
    }),
    [alepha],
  );

  return { user, ...methods };
};
