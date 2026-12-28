import { Capacitor } from "@capacitor/core";
import { $module } from "alepha";
import { FileSources } from "alepha/react";
import { ReactAuthTransport } from "alepha/react/auth";
import { WebSocketChannelConnection } from "alepha/websocket";

import { AppStateProvider } from "./providers/AppStateProvider.ts";
import { BackButtonProvider } from "./providers/BackButtonProvider.ts";
import { BadgeProvider } from "./providers/BadgeProvider.ts";
import { CapacitorConfigProvider } from "./providers/CapacitorConfigProvider.ts";
import { ContentInspector } from "./providers/ContentInspector.ts";
import { DeepLinkProvider } from "./providers/DeepLinkProvider.ts";
import { DeviceProvider } from "./providers/DeviceProvider.ts";
import { HapticsProvider } from "./providers/HapticsProvider.ts";
import { IdentitySheetProvider } from "./providers/IdentitySheetProvider.ts";
import { NativeAppStateProvider } from "./providers/NativeAppStateProvider.ts";
import { NativeAuthTransport } from "./providers/NativeAuthTransport.ts";
import { NativeBackButtonProvider } from "./providers/NativeBackButtonProvider.ts";
import { NativeBadgeProvider } from "./providers/NativeBadgeProvider.ts";
import { NativeDeepLinkProvider } from "./providers/NativeDeepLinkProvider.ts";
import { NativeDeviceProvider } from "./providers/NativeDeviceProvider.ts";
import { NativeHapticsProvider } from "./providers/NativeHapticsProvider.ts";
import { NativeIdentitySheetProvider } from "./providers/NativeIdentitySheetProvider.ts";
import { NativePushNotificationsProvider } from "./providers/NativePushNotificationsProvider.ts";
import { NativeShareProvider } from "./providers/NativeShareProvider.ts";
import { NativeSplashScreenProvider } from "./providers/NativeSplashScreenProvider.ts";
import { NativeStatusBarProvider } from "./providers/NativeStatusBarProvider.ts";
import { NativeSystemBrowserProvider } from "./providers/NativeSystemBrowserProvider.ts";
import { NativeTokenStorageProvider } from "./providers/NativeTokenStorageProvider.ts";
import { PushNotificationsProvider } from "./providers/PushNotificationsProvider.ts";
import { ShareProvider } from "./providers/ShareProvider.ts";
import { SplashScreenProvider } from "./providers/SplashScreenProvider.ts";
import { StatusBarProvider } from "./providers/StatusBarProvider.ts";
import { SystemBrowserProvider } from "./providers/SystemBrowserProvider.ts";
import { TokenStorageProvider } from "./providers/TokenStorageProvider.ts";
import { WebContentProvider } from "./providers/WebContentProvider.ts";
import { NativeBrowserSignIn } from "./services/NativeBrowserSignIn.ts";
import { NativeChrome } from "./services/NativeChrome.ts";
import { NativeFileSources } from "./services/NativeFileSources.ts";
import { NativeSession } from "./services/NativeSession.ts";
import { NativeSignIn } from "./services/NativeSignIn.ts";
import { NativeSwipeBack } from "./services/NativeSwipeBack.ts";
import { NativeWebSocketConnection } from "./services/NativeWebSocketConnection.ts";

// ---------------------------------------------------------------------------------------------------------------------

export * from "./interfaces/DeepLink.ts";
export * from "./interfaces/DeviceInfo.ts";
export * from "./interfaces/PushNotification.ts";
export * from "./interfaces/WebContent.ts";
export * from "./providers/AppStateProvider.ts";
export * from "./providers/BackButtonProvider.ts";
export * from "./providers/BadgeProvider.ts";
export * from "./providers/CapacitorConfigProvider.ts";
export * from "./providers/ContentInspector.ts";
export * from "./providers/DeepLinkProvider.ts";
export * from "./providers/DeviceProvider.ts";
export * from "./providers/HapticsProvider.ts";
export * from "./providers/IdentitySheetProvider.ts";
export * from "./providers/MemoryAppStateProvider.ts";
export * from "./providers/MemoryBackButtonProvider.ts";
export * from "./providers/MemoryBadgeProvider.ts";
export * from "./providers/MemoryCapacitorConfigProvider.ts";
export * from "./providers/MemoryContentInspector.ts";
export * from "./providers/MemoryDeepLinkProvider.ts";
export * from "./providers/MemoryDeviceProvider.ts";
export * from "./providers/MemoryHapticsProvider.ts";
export * from "./providers/MemoryIdentitySheetProvider.ts";
export * from "./providers/MemoryPushNotificationsProvider.ts";
export * from "./providers/MemorySplashScreenProvider.ts";
export * from "./providers/MemoryStatusBarProvider.ts";
export * from "./providers/MemoryShareProvider.ts";
export * from "./providers/MemorySystemBrowserProvider.ts";
export * from "./providers/MemoryTokenStorageProvider.ts";
export * from "./providers/MemoryWebContentProvider.ts";
export * from "./providers/NativeAppStateProvider.ts";
export * from "./providers/NativeAuthTransport.ts";
export * from "./providers/NativeBackButtonProvider.ts";
export * from "./providers/NativeBadgeProvider.ts";
export * from "./providers/NativeDeepLinkProvider.ts";
export * from "./providers/NativeDeviceProvider.ts";
export * from "./providers/NativeHapticsProvider.ts";
export * from "./providers/NativeIdentitySheetProvider.ts";
export * from "./providers/NativePushNotificationsProvider.ts";
export * from "./providers/NativeSplashScreenProvider.ts";
export * from "./providers/NativeStatusBarProvider.ts";
export * from "./providers/NativeShareProvider.ts";
export * from "./providers/NativeSystemBrowserProvider.ts";
export * from "./providers/NativeTokenStorageProvider.ts";
export * from "./providers/PushNotificationsProvider.ts";
export * from "./providers/SplashScreenProvider.ts";
export * from "./providers/StatusBarProvider.ts";
export * from "./providers/ShareProvider.ts";
export * from "./providers/SystemBrowserProvider.ts";
export * from "./providers/TokenStorageProvider.ts";
export * from "./providers/WebContentProvider.ts";
export * from "./schemas/capacitorPublicConfigSchema.ts";
export * from "./services/NativeBrowserSignIn.ts";
export * from "./services/NativeChrome.ts";
export * from "./services/NativeFileSources.ts";
export * from "./services/NativeSession.ts";
export * from "./services/NativeSignIn.ts";
export * from "./services/NativeSwipeBack.ts";
export * from "./services/NativeWebSocketConnection.ts";

// ---------------------------------------------------------------------------------------------------------------------

declare module "alepha" {
  interface Hooks {
    /**
     * The app moved to the foreground (`active: true`) or the background.
     */
    "capacitor:app:stateChanged": {
      active: boolean;
    };
    /**
     * A native sign-out finished. `revoked` is false when the server could
     * not confirm the session was revoked; the device is signed out either
     * way.
     */
    "capacitor:auth:signedOut": {
      revoked: boolean;
    };
    /**
     * A sign-in that went through the system browser came back: a session was
     * opened, the user refused, or it could not be finished.
     */
    "capacitor:auth:browserReturned": {
      outcome: "signedIn" | "cancelled" | "failed";
    };
    /**
     * The native push token was issued or rotated.
     */
    "capacitor:push:tokenRefreshed": {
      token: string;
    };
    /**
     * A push notification arrived while the app was in the foreground.
     */
    "capacitor:push:received": {
      notification: {
        id?: string;
        title?: string;
        body?: string;
        data: Record<string, string>;
        href?: string;
      };
    };
    /**
     * The user tapped a push notification.
     */
    "capacitor:push:tapped": {
      notification: {
        id?: string;
        title?: string;
        body?: string;
        data: Record<string, string>;
        href?: string;
      };
      actionId?: string;
    };
  }
}

// ---------------------------------------------------------------------------------------------------------------------

/**
 * Native capabilities for an Alepha app running in a Capacitor shell.
 *
 * Import this module in the app's browser entry. Inside the native shell it
 * binds the native implementations; in a plain browser, web fallbacks; so
 * the same app code runs on both, and app code never imports `@capacitor/*`.
 *
 * - {@link CapacitorConfigProvider}: the shell's public configuration, and
 *   every host-less `$client` pointed at its API;
 * - {@link WebContentProvider}: which web layer is running (bundled, dev, or
 *   a live update, through a source added to {@link ContentInspector});
 * - {@link HapticsProvider}, {@link AppStateProvider}, {@link DeviceProvider},
 *   {@link StatusBarProvider};
 * - {@link DeepLinkProvider}: `<scheme>://app/<path>` links, cold and warm;
 * - {@link BackButtonProvider}: the Android back button as a chain of
 *   handlers, then the router's history, then exit;
 * - natively, {@link NativeChrome}: `data-native` on `<html>`, the splash
 *   hidden on the first settled screen ({@link SplashScreenProvider}), the
 *   status bar following the theme and the page's colour;
 * - natively, on iOS, a swipe from the screen's edge goes back, which
 *   {@link NativeSwipeBack} pauses while a dialog is open;
 * - natively, {@link NativeAuthTransport}: `ReactAuth` signs in against the
 *   API with a password and keeps the session in secure storage
 *   ({@link TokenStorageProvider}) as a Bearer token. Register this module
 *   before the one importing `AlephaReactAuth`;
 * - natively, {@link NativeBrowserSignIn}: the website's own sign-in page in
 *   the phone's browser ({@link SystemBrowserProvider}), and back;
 * - natively, {@link NativeSignIn}: the phone's own Apple and Google sheets
 *   ({@link IdentitySheetProvider}), once `capacitor({ signIn })` declares
 *   them;
 * - natively, {@link NativeWebSocketConnection}: every `$channel` connects to
 *   the API with that session;
 * - natively, {@link NativeFileSources}: the API's files are loaded with that
 *   session for `useFileSource`, and a link to one opens the share sheet
 *   ({@link ShareProvider});
 * - {@link PushNotificationsProvider}: permission, token and taps of push
 *   notifications, once the app installs `@capacitor-firebase/messaging`;
 * - {@link BadgeProvider}: the number on the app's icon on iOS, once the app
 *   installs `@capawesome/capacitor-badge`.
 *
 * Each has a `Memory*` implementation for specs: substitute it before this
 * module is registered.
 *
 * There is no native navigation plugin: tabs, stacks and transitions are the
 * `$page` router's, in the DOM, with the platform's chrome around them (status
 * bar, splash, safe areas, back button, haptics). An adopting product reopens
 * that choice only after two App Store guideline 4.2 rejections.
 *
 * The shell and its native projects are made by `@alepha/capacitor/cli`.
 *
 * @module alepha.capacitor
 */
export const AlephaCapacitor = $module({
  name: "alepha.capacitor",
  register: (alepha) => {
    // A substitution a spec made earlier wins: the first one recorded is the
    // one kept.
    if (Capacitor.isNativePlatform()) {
      alepha.with({ provide: HapticsProvider, use: NativeHapticsProvider });
      alepha.with({ provide: AppStateProvider, use: NativeAppStateProvider });
      alepha.with({ provide: DeviceProvider, use: NativeDeviceProvider });
      alepha.with({ provide: StatusBarProvider, use: NativeStatusBarProvider });
      alepha.with({ provide: DeepLinkProvider, use: NativeDeepLinkProvider });
      alepha.with({
        provide: SplashScreenProvider,
        use: NativeSplashScreenProvider,
      });
      alepha.with({
        provide: BackButtonProvider,
        use: NativeBackButtonProvider,
      });
      alepha.with({
        provide: PushNotificationsProvider,
        use: NativePushNotificationsProvider,
      });
      alepha.with({ provide: BadgeProvider, use: NativeBadgeProvider });
      alepha.with(NativeChrome);
      alepha.with(NativeSwipeBack);
      alepha.with({
        provide: SystemBrowserProvider,
        use: NativeSystemBrowserProvider,
      });
      alepha.with({
        provide: IdentitySheetProvider,
        use: NativeIdentitySheetProvider,
      });
      alepha.with({ provide: ShareProvider, use: NativeShareProvider });
      alepha.with({ provide: FileSources, use: NativeFileSources });
      alepha.with({
        provide: TokenStorageProvider,
        use: NativeTokenStorageProvider,
      });
      // Token custody: register this module before AlephaReactAuth (the app's
      // web module), so ReactAuth is built with this transport.
      alepha.with({ provide: ReactAuthTransport, use: NativeAuthTransport });
      alepha.with({
        provide: WebSocketChannelConnection,
        use: NativeWebSocketConnection,
      });
    }
  },
  services: [
    CapacitorConfigProvider,
    ContentInspector,
    WebContentProvider,
    HapticsProvider,
    AppStateProvider,
    DeviceProvider,
    StatusBarProvider,
    TokenStorageProvider,
    SystemBrowserProvider,
    ShareProvider,
    NativeSession,
    NativeBrowserSignIn,
    IdentitySheetProvider,
    NativeSignIn,
    DeepLinkProvider,
    SplashScreenProvider,
    BackButtonProvider,
    PushNotificationsProvider,
    BadgeProvider,
  ],
});
