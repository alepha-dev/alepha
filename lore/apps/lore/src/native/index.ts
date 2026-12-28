import "./native.css";
import { AlephaCapacitor, NativeChrome } from "@alepha/capacitor";
import { AlephaCapacitorOta } from "@alepha/capacitor/ota";
import { BotConsent, LoreCoreWeb, PublicUrl } from "@lore/core/web";
import { $module } from "alepha";
import { ReactBootHealth } from "alepha/react/router";

import { PhoneTouch } from "../web/phone/PhoneTouch.ts";
import { LoreNativeChrome } from "./LoreNativeChrome.ts";
import { NativeBadge } from "./NativeBadge.ts";
import { NativeBotConsent } from "./NativeBotConsent.ts";
import { NativeI18n } from "./NativeI18n.ts";
import { NativeKeyboard } from "./NativeKeyboard.ts";
import NativeOffline from "./NativeOffline.tsx";
import { NativePublicUrl } from "./NativePublicUrl.ts";
import { NativePush } from "./NativePush.ts";
import { NativeShell } from "./NativeShell.ts";
import { NativeStage } from "./NativeStage.ts";
import { NativeTouch } from "./NativeTouch.ts";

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
    alepha.with({ provide: NativeChrome, use: LoreNativeChrome });
    alepha.with(AlephaCapacitor);
    alepha.with(AlephaCapacitorOta);
    // The opening covers the rest of the boot.
    alepha.inject(NativeStage).launch();
    alepha.inject(ReactBootHealth).offlineScreen = NativeOffline;
    alepha.with({ provide: PublicUrl, use: NativePublicUrl });
    alepha.with({ provide: BotConsent, use: NativeBotConsent });
    alepha.with({ provide: PhoneTouch, use: NativeTouch });
    alepha.with(LoreCoreWeb);
    alepha.inject(NativeI18n);
    alepha.inject(NativeKeyboard);
    alepha.inject(NativeShell);
    alepha.inject(NativePush);
    alepha.inject(NativeBadge);
  },
});
