# @alepha/capacitor - Core

Native iOS and Android apps for Alepha: a Capacitor shell, native capabilities behind DI providers, and the alepha capacitor commands.

## Installation

```bash
npm install @alepha/capacitor
```

## Overview

Native capabilities for an Alepha app running in a Capacitor shell.

Import this module in the app's browser entry. Inside the native shell it
binds the native implementations; in a plain browser, web fallbacks; so
the same app code runs on both, and app code never imports `@capacitor/*`.

- `CapacitorConfigProvider`: the shell's public configuration, and
  every host-less `$client` pointed at its API;
- `WebContentProvider`: which web layer is running (bundled, dev, or
  a live update, through a source added to `ContentInspector`);
- `HapticsProvider`, `AppStateProvider`, `DeviceProvider`,
  `StatusBarProvider`;
- `DeepLinkProvider`: `<scheme>://app/<path>` links, cold and warm;
- `BackButtonProvider`: the Android back button as a chain of
  handlers, then the router's history, then exit;
- natively, `NativeChrome`: `data-native` on `<html>`, the splash
  hidden on the first settled screen (`SplashScreenProvider`), the
  status bar following the theme and the page's colour;
- natively, on iOS, a swipe from the screen's edge goes back, which
  `NativeSwipeBack` pauses while a dialog is open;
- natively, `NativeAuthTransport`: `ReactAuth` signs in against the
  API with a password and keeps the session in secure storage
  (`TokenStorageProvider`) as a Bearer token. Register this module
  before the one importing `AlephaReactAuth`;
- natively, `NativeBrowserSignIn`: the website's own sign-in page in
  the phone's browser (`SystemBrowserProvider`), and back;
- natively, `NativeSignIn`: the phone's own Apple and Google sheets
  (`IdentitySheetProvider`), once `capacitor({ signIn })` declares
  them;
- natively, `NativeWebSocketConnection`: every `$channel` connects to
  the API with that session;
- natively, `NativeFileSources`: the API's files are loaded with that
  session for `useFileSource`, and a link to one opens the share sheet
  (`ShareProvider`);
- `PushNotificationsProvider`: permission, token and taps of push
  notifications, once the app installs `@capacitor-firebase/messaging`;
- `BadgeProvider`: the number on the app's icon on iOS, once the app
  installs `@capawesome/capacitor-badge`.

Each has a `Memory*` implementation for specs: substitute it before this
module is registered.

There is no native navigation plugin: tabs, stacks and transitions are the
`$page` router's, in the DOM, with the platform's chrome around them (status
bar, splash, safe areas, back button, haptics). An adopting product reopens
that choice only after two App Store guideline 4.2 rejections.

The shell and its native projects are made by `@alepha/capacitor/cli`.

## API Reference

### Providers

- [`AppStateProvider`](/docs/reference-providers-appstateprovider) - Whether the app is in the foreground, and the event when that changes.
- [`BackButtonProvider`](/docs/reference-providers-backbuttonprovider) - The Android back button, as a chain rather than a registry of overlays.
- [`BadgeProvider`](/docs/reference-providers-badgeprovider) - The number on the app's icon.
- [`CapacitorConfigProvider`](/docs/reference-providers-capacitorconfigprovider) - The public configuration of a native shell, as its build baked it.
- [`ContentInspector`](/docs/reference-providers-contentinspector) - Answers which web layer is running, for `WebContentProvider`.
- [`DeepLinkProvider`](/docs/reference-providers-deeplinkprovider) - Custom-scheme deep links: `<scheme>://app/<path>?query#hash` opens that
- [`DeviceProvider`](/docs/reference-providers-deviceprovider) - What the app runs on. The web implementation (this class) says only what a
- [`HapticsProvider`](/docs/reference-providers-hapticsprovider) - Touch feedback. A no-op on the web, where there is nothing to vibrate
- [`IdentitySheetProvider`](/docs/reference-providers-identitysheetprovider) - The phone's own sheets to pick an Apple or Google account, in front of the
- [`MemoryAppStateProvider`](/docs/reference-providers-memoryappstateprovider) - An app state a spec moves by hand.
- [`MemoryBackButtonProvider`](/docs/reference-providers-memorybackbuttonprovider) - Records the exits a spec's presses caused, instead of closing anything.
- [`MemoryBadgeProvider`](/docs/reference-providers-memorybadgeprovider) - Keeps the icon's number in memory, for specs.
- [`MemoryCapacitorConfigProvider`](/docs/reference-providers-memorycapacitorconfigprovider) - A shell configuration set by hand, for specs. `undefined` is a web build.
- [`MemoryContentInspector`](/docs/reference-providers-memorycontentinspector) - An inspector answering whatever a spec sets, `ota` included, for specs
- [`MemoryDeepLinkProvider`](/docs/reference-providers-memorydeeplinkprovider) - Deep links a spec plays: a launch URL, and links opened later.
- [`MemoryDeviceProvider`](/docs/reference-providers-memorydeviceprovider) - A device a spec describes.
- [`MemoryHapticsProvider`](/docs/reference-providers-memoryhapticsprovider) - Records every haptic a spec triggered.
- [`MemoryIdentitySheetProvider`](/docs/reference-providers-memoryidentitysheetprovider) - A phone whose sheets a spec answers.
- [`MemoryPushNotificationsProvider`](/docs/reference-providers-memorypushnotificationsprovider) - In-memory push notifications provider for specs.
- [`MemoryShareProvider`](/docs/reference-providers-memoryshareprovider) - Records the files a spec's app offered.
- [`MemorySplashScreenProvider`](/docs/reference-providers-memorysplashscreenprovider) - Counts the hides a spec caused.
- [`MemoryStatusBarProvider`](/docs/reference-providers-memorystatusbarprovider) - Records what a spec asked of the status bar.
- [`MemorySystemBrowserProvider`](/docs/reference-providers-memorysystembrowserprovider) - Records the pages a spec's app opened.
- [`MemoryTokenStorageProvider`](/docs/reference-providers-memorytokenstorageprovider) - Session tokens in a map, for specs.
- [`MemoryWebContentProvider`](/docs/reference-providers-memorywebcontentprovider) - Web content set by hand, every mode included, for specs.
- [`NativeAppStateProvider`](/docs/reference-providers-nativeappstateprovider) - Foreground and background from `@capacitor/app`, which a WebView's own
- [`NativeAuthTransport`](/docs/reference-providers-nativeauthtransport) - `ReactAuth`'s transport inside a native shell: password sign-in against
- [`NativeBackButtonProvider`](/docs/reference-providers-nativebackbuttonprovider) - The hardware back button from `@capacitor/app` (Android; iOS has none).
- [`NativeBadgeProvider`](/docs/reference-providers-nativebadgeprovider) - The icon's number over `@capawesome/capacitor-badge`, on iOS only: Android
- [`NativeDeepLinkProvider`](/docs/reference-providers-nativedeeplinkprovider) - Deep links from `@capacitor/app`: the launch URL and `appUrlOpen`.
- [`NativeDeviceProvider`](/docs/reference-providers-nativedeviceprovider) - Device information from `@capacitor/device`.
- [`NativeHapticsProvider`](/docs/reference-providers-nativehapticsprovider) - Haptics through `@capacitor/haptics`, loaded on first use so a web build
- [`NativeIdentitySheetProvider`](/docs/reference-providers-nativeidentitysheetprovider) - The sheets through this package's own plugin, `IdentitySheet`:
- [`NativePushNotificationsProvider`](/docs/reference-providers-nativepushnotificationsprovider) - Push notifications over `@capacitor-firebase/messaging`.
- [`NativeShareProvider`](/docs/reference-providers-nativeshareprovider) - The share sheet through `@capacitor/share`. The sheet takes a file on the
- [`NativeSplashScreenProvider`](/docs/reference-providers-nativesplashscreenprovider) - The splash through `@capacitor/splash-screen`, loaded on first use so a web
- [`NativeStatusBarProvider`](/docs/reference-providers-nativestatusbarprovider) - The status bar through Capacitor's own `SystemBars`.
- [`NativeSystemBrowserProvider`](/docs/reference-providers-nativesystembrowserprovider) - The system browser through `@capacitor/browser`: `SFSafariViewController`
- [`NativeTokenStorageProvider`](/docs/reference-providers-nativetokenstorageprovider) - Session tokens in the Keychain (iOS) or the Keystore (Android), through
- [`PushNotificationsProvider`](/docs/reference-providers-pushnotificationsprovider) - Push notifications for a Capacitor native shell.
- [`ShareProvider`](/docs/reference-providers-shareprovider) - The phone's share sheet, where a file is saved, printed or opened in another
- [`SplashScreenProvider`](/docs/reference-providers-splashscreenprovider) - The native launch splash. A no-op on the web, which has none.
- [`StatusBarProvider`](/docs/reference-providers-statusbarprovider) - The system bars of a native shell, over `SystemBars` from `@capacitor/core`
- [`SystemBrowserProvider`](/docs/reference-providers-systembrowserprovider) - The phone's own browser, opened over the app: a real browser, with its
- [`TokenStorageProvider`](/docs/reference-providers-tokenstorageprovider) - Where a native app keeps its session tokens.
- [`WebContentProvider`](/docs/reference-providers-webcontentprovider) - Read-only: where the running web layer came from.
