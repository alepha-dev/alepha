import { HapticsProvider } from "@alepha/capacitor";
import { $inject } from "alepha";

import { PhoneTouch } from "../web/phone/PhoneTouch.ts";

/**
 * A tap on the bar, felt in the hand.
 */
export class NativeTouch extends PhoneTouch {
  protected readonly haptics = $inject(HapticsProvider);

  public override selection(): void {
    void this.haptics.selection();
  }

  public override open(): void {
    void this.haptics.impact("light");
  }
}
