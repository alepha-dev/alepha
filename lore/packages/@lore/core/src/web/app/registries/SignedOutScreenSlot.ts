import { AlephaError } from "alepha";
import type { ComponentType } from "react";

/**
 * What a visitor who is not signed in sees on the home and sign-in pages, as
 * a slot of core's (#Q5947). Empty on the website, which draws its own two
 * pages. The iOS and Android app fills it with its opening screen: a WebView
 * cannot show the website's sign-in form (its captcha refuses to run there),
 * so the app signs in through the phone's browser.
 *
 * Filled once, at boot.
 */
export class SignedOutScreenSlot {
  protected screen?: ComponentType<SignedOutScreenProps>;

  public fill(screen: ComponentType<SignedOutScreenProps>): void {
    if (this.screen) {
      throw new AlephaError("The signed-out screen slot is already filled");
    }
    this.screen = screen;
  }

  /**
   * The screen, or undefined while unfilled.
   */
  public get Screen(): ComponentType<SignedOutScreenProps> | undefined {
    return this.screen;
  }
}

export interface SignedOutScreenProps {
  /**
   * The path to open once signed in: the page the visitor was sent away from.
   */
  redirect?: string;
}
