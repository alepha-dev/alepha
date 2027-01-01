import type { ComponentType } from "react";

/**
 * Places on the sign-in page for content a module brings: inside the
 * sign-in card, under its own sign-in methods (`methods`: another way to
 * sign in, such as a company's own portal), or below the card (`below`: a
 * notice, a link).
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
   * Rendered inside the sign-in card, under the credentials form and the
   * external providers, in order. A component here draws its own "or"
   * divider unless `divided` says the card already drew one, so nothing is
   * left dangling when it renders nothing.
   */
  public readonly methods: Array<ComponentType<AuthLoginSlotProps>> = [];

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
  /**
   * The card already drew an "or" above the external providers: a `methods`
   * slot joins their group instead of drawing a second one. Always false
   * for `below`.
   */
  divided?: boolean;
}
