/**
 * An identity provider whose own sign-in sheet a phone may have.
 */
export type IdentitySheetName = "apple" | "google";

/**
 * What a sheet gave: the provider's ID token for this app, and what Apple
 * says beside it. The name comes the first time only.
 */
export interface IdentitySheetResult {
  idToken: string;
  authorizationCode?: string;
  givenName?: string;
  familyName?: string;
}

/**
 * The phone's own sheets to pick an Apple or Google account, in front of the
 * app. {@link NativeSignIn} is what signs in with one.
 *
 * On the web (this class) there is none.
 */
export class IdentitySheetProvider {
  /**
   * The sheets this phone and this build of the app have.
   */
  public async available(): Promise<IdentitySheetName[]> {
    return [];
  }

  /**
   * Show a sheet. `nonce` ends up as it is in the ID token.
   *
   * Resolves with `"cancelled"` when the person closed it, and with
   * `"unavailable"` when the phone cannot show it after all: another way to
   * sign in is then to be offered.
   */
  public async show(
    _name: IdentitySheetName,
    _nonce: string,
  ): Promise<IdentitySheetResult | "cancelled" | "unavailable"> {
    return "unavailable";
  }
}
