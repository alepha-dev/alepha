import { ShellExtensionRegistry } from "@lore/core/web";
import { $inject } from "alepha";

import PhoneTabBar from "./PhoneTabBar.tsx";

/**
 * Puts the phone's bar in every project page (#Q6094).
 */
export class PhoneShell {
  protected readonly shell = $inject(ShellExtensionRegistry);

  constructor() {
    this.shell.registerProjectOverlay({
      key: "phone-tabs",
      component: PhoneTabBar,
    });
  }
}
