import type { ComponentType } from "react";

/**
 * A place on the sign-in page for content a module brings, below the
 * sign-in card: a list of demo accounts to sign in as, a notice, a link.
 *
 * A registry rather than a prop, so a module fills it from its `register`
 * and an app that mounts `AuthRouter` (or `AuthLogin` itself) shows it with
 * no change to its own code:
 *
 * ```ts
 * export const DemoAccounts = $module({
 *   name: "demo.accounts",
 *   register(alepha) {
 *     alepha.inject(AuthLoginSlots).below.push(DemoAccountList);
 *   },
 * });
 * ```
 *
 * Each component renders nothing when it has nothing to say. It receives
 * the post-sign-in `redirect` the page was opened with.
 */
export class AuthLoginSlots {
  /**
   * Rendered under the sign-in card, in order.
   */
  public readonly below: Array<ComponentType<AuthLoginSlotProps>> = [];
}

/**
 * What a sign-in page slot is handed.
 */
export interface AuthLoginSlotProps {
  /**
   * Where the page sends the visitor once signed in, already checked as an
   * in-app path.
   */
  redirect: string;
}
