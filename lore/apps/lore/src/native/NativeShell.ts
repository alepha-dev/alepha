import { BackButtonProvider, HapticsProvider } from "@alepha/capacitor";
import { SigilRoot } from "@alepha/lore/sigil";
import { ShellExtensionRegistry, SignedOutScreenSlot } from "@lore/core/web";
import { $hook, $inject } from "alepha";
import { $logger } from "alepha/logger";
import { RootComponentsProvider } from "alepha/react/router";
import { isValidElement } from "react";

import NativeSignedOut from "./NativeSignedOut.tsx";
import NativeTabBar from "./NativeTabBar.tsx";

/**
 * What the app adds to and takes from the website's chrome (#Q5948): its
 * first page, its tab bar, the back button, the vibration when something
 * fails, and no floating feedback button, which covers what a thumb reaches.
 */
export class NativeShell {
  protected readonly log = $logger();
  protected readonly shell = $inject(ShellExtensionRegistry);
  protected readonly signedOut = $inject(SignedOutScreenSlot);
  protected readonly roots = $inject(RootComponentsProvider);
  protected readonly haptics = $inject(HapticsProvider);
  protected readonly backButton = $inject(BackButtonProvider);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.signedOut.fill(NativeSignedOut);
      this.shell.registerProjectOverlay({
        key: "native-tabs",
        component: NativeTabBar,
      });
      this.roots.rootComponents = this.roots.rootComponents.filter(
        (node) => !(isValidElement(node) && node.type === SigilRoot),
      );
      this.backButton.register(() => this.closeTopmost());
    },
  });

  protected readonly onSuccess = $hook({
    on: "react:action:success",
    handler: ({ type }) => {
      if (type === "form") {
        this.vibrate("success");
      }
    },
  });

  protected readonly onError = $hook({
    on: "react:action:error",
    // One its page already shows quietly, such as a refresh in the
    // background, does not shake the phone.
    handler: ({ handled }) => {
      if (!handled) {
        this.vibrate("error");
      }
    },
  });

  /**
   * Close the dialog, sheet or menu on top, as Escape does on a keyboard.
   *
   * @returns whether there was one
   */
  protected closeTopmost(): boolean {
    const open = [
      ...document.querySelectorAll(
        ':is([role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]):not([data-closed])',
      ),
    ].at(-1);
    if (!open) {
      return false;
    }
    const focused = document.activeElement;
    (focused && open.contains(focused) ? focused : open).dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        code: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    return true;
  }

  protected vibrate(outcome: "success" | "error"): void {
    this.haptics
      .notification(outcome)
      .catch((error) => this.log.debug("No haptics", error));
  }
}
