import "./native.css";
import { AlephaCapacitor } from "@alepha/capacitor";
import { LoreCoreWeb } from "@lore/core/web";
import { $module } from "alepha";

import { NativeI18n } from "./NativeI18n.ts";
import { NativeKeyboard } from "./NativeKeyboard.ts";
import { NativePush } from "./NativePush.ts";
import { NativeShell } from "./NativeShell.ts";
import { NativeStage } from "./NativeStage.ts";

/**
 * Lore as an iOS and an Android app (#E253): the framework's native shell,
 * the opening, and what a phone expects around the same pages.
 *
 * Imported by `main.browser.ts` inside the shell only, before every web
 * module: `AlephaCapacitor` replaces how `ReactAuth` holds a session, so it
 * comes before whatever builds it.
 *
 * @module
 */
export const LoreNative = $module({
  name: "lore.native",
  register(alepha) {
    alepha.with(AlephaCapacitor);
    // The opening covers the rest of the boot.
    alepha.inject(NativeStage).launch();
    alepha.with(LoreCoreWeb);
    alepha.inject(NativeI18n);
    alepha.inject(NativeKeyboard);
    alepha.inject(NativeShell);
    alepha.inject(NativePush);
  },
});
