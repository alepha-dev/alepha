import { NativeChrome } from "@alepha/capacitor";

/**
 * The framework's native chrome, with the opening (`NativeStage`) in front of
 * the page: while it is up, the Android system bars take its night (#Q6072).
 */
export class LoreNativeChrome extends NativeChrome {
  protected override surfaces(): Array<Element | null> {
    return [document.querySelector(".lore-stage"), ...super.surfaces()];
  }
}
