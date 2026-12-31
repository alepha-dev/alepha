# Native Apps (iOS and Android)

`@alepha/capacitor` turns an Alepha app into an iOS and an Android app. The same `$page` router,
React components and DI services run inside a [Capacitor](https://capacitorjs.com) WebView, bundled
into the binary, and call an ordinary Alepha backend over HTTPS. Native capabilities (secure
storage, haptics, deep links, the status bar, the back button) sit behind providers, so app code
never imports `@capacitor/*`.

There is no native navigation plugin: tabs, stacks and transitions are the router's, in the DOM,
with the platform's chrome around them.

## Requirements

- **iOS**: macOS with Xcode, and the iOS platform its SDK names (Xcode > Settings > Components). The
  iOS project uses the Swift Package Manager, Capacitor's default; CocoaPods projects are refused.
- **Android**: a JDK 21 (Android Studio's `Contents/jbr/Contents/Home` works as `JAVA_HOME`) and the
  Android SDK (`ANDROID_HOME`).
- Capacitor 9.2, pinned by the package. A free Apple account is enough to run on your own iPhone
  (the signature lasts 7 days); nothing here needs a paid account or submits to a store.

Proven so far on an iOS 26.5 simulator, an Android 16 emulator and a Pixel 7a on Android 17; not
yet on a physical iPhone.

## Declare the app

```ts
// alepha.config.ts
import { capacitor } from "@alepha/capacitor/cli";
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  plugins: [
    capacitor({
      appId: "com.example.notes",
      appName: "Notes",
      scheme: "notes",
      apiUrl: process.env.NOTES_API_URL,
      icon: { source: "assets/icon.svg", background: "#FFFFFF" },
    }),
  ],
});
```

| Key                  | Meaning                                                                                              |
| -------------------- | ---------------------------------------------------------------------------------------------------- |
| `appId`              | Bundle identifier (iOS) and application id (Android), reverse-DNS                                    |
| `appName`            | The name under the icon                                                                              |
| `scheme`             | The custom URL scheme of deep links, without `://`                                                   |
| `apiUrl`             | The origin of the API the app calls. Falls back to `PUBLIC_URL`; a path or query is refused          |
| `icon`               | A square PNG of at least 1024 px, or an SVG, and the colour behind it                                |
| `iosTeamId`          | The Apple team that signs device builds                                                              |
| `env`                | Values the browser code may read. They ship inside the app: names that look like secrets are refused |
| `platforms`          | The native projects the app has, both by default                                                     |
| `iosLocalNetworking` | The iOS app ships `NSAllowsLocalNetworking` on purpose, see [Build a binary](#build-a-binary)        |
| `config`             | Extra `capacitor.config.ts` settings, typically plugin options. It cannot set `server.url`           |
| `variants`           | Other installable apps from the same code, see [Variants](#variants)                                 |
| `ota`                | Over-the-air updates: `publicKey` and the server `url`, see [Live updates](#live-updates)            |
| `push`               | The Firebase config files of the app, see [Push notifications](#push-notifications)                  |
| `signIn`             | The phone's own Apple and Google sheets, see [Sign-in sheets](#the-phones-own-sign-in-sheets)        |

Register the native module in the browser entry, before the module that imports `AlephaReactAuth`:

```ts
// src/main.browser.ts
import { AlephaCapacitor } from "@alepha/capacitor";
import { Alepha, run } from "alepha";

import { WebModule } from "./web/index.ts";

const alepha = Alepha.create();
alepha.with(AlephaCapacitor);
alepha.with(WebModule);

run(alepha);
```

In a plain browser `AlephaCapacitor` binds web fallbacks and changes nothing, so the same entry
serves the website.

## Create the native projects

```bash
npx alepha capacitor init
```

`init` installs the pinned Capacitor packages, writes `capacitor.config.ts` (generated, do not edit
it: change `capacitor({ ... })`), runs `cap add` for each platform, and writes the app's identity
into the native projects: bundle id, display name, the URL scheme, and the icons and splash
generated from `icon`. It is idempotent: a second run writes nothing. `--platform ios` limits it to
one platform.

`ios/` and `android/` are source and are checked in. Their build outputs, `dist-capacitor/` and
signing keys are ignored.

## The app shell

```bash
npx alepha capacitor sync
```

`sync` builds a lean static shell into `dist-capacitor/` (never `dist/`, so a web deploy is
untouched) and copies it into the native projects; `--web-only` stops after the shell. The shell
renders no page on the server: it is the app's document with an empty root, `viewport-fit=cover`,
and the public configuration baked in as a Vite `define`: `appId`, `variant`, `scheme`, `mode`,
`apiUrl`, `env` and, when live updates are configured, `ota` (its `url` only), nothing else.

Syncing does not change an app already installed on a phone: the shell lives inside the binary, so
rebuild it.

### Calling the API

Every host-less `$client` and `useClient()` call goes to `apiUrl`: the WebView's own origin
(`capacitor://localhost` on iOS, `https://localhost` on Android) serves the shell and nothing else.
Calls take the remote path and are not batched.

The API must admit those two origins. `CAPACITOR_ORIGINS` from `alepha/server/cors` names them, with
credentials off:

```ts check
import { $hook, $inject, Alepha } from "alepha";
import { CAPACITOR_ORIGINS, corsOptions } from "alepha/server/cors";

export class CorsPolicy {
  protected readonly alepha = $inject(Alepha);

  protected readonly onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.alepha.store.mut(corsOptions, (options) => ({
        ...options,
        origin: CAPACITOR_ORIGINS,
        credentials: false,
      }));
    },
  });
}
```

`origin` is a comma-separated list: append the dev server's origin while developing on a phone,
since a development run loads the app from it.

### Sign-in

Inside the native shell, `ReactAuth` signs in with a password against `apiUrl` and keeps the session
in the platform's secure storage (Keychain, Android Keystore), sending it as a `Bearer` token with
`credentials: "omit"`: a cookie of the API's origin would never reach the WebView. Only host-less
calls to `apiUrl` carry the token. MFA completes through the same transport.

- Concurrent requests that need a fresh token share one refresh.
- A refused refresh clears the session; a refresh that gets no response keeps it, so a phone offline
  for a day is still signed in.
- Signing out revokes the session on the server, so its refresh token is refused from then on. An
  access token already issued stays valid until it expires (15 minutes by default), as on the web.

### Sign-in through the phone's browser

A captcha, Google or a passkey does not work inside a WebView. `NativeBrowserSignIn` opens the website's
own sign-in page in the phone's browser instead (`SFSafariViewController` on iOS, a Custom Tab on
Android), and comes back to the app signed in.

The server declares the app as one of its own clients. It needs the realm's
[`oauth` feature](/docs/guides-security-oauth-server):

```typescript
// src/main.server.ts
import { oauthOptions } from "alepha/api/oauth";

alepha.set(oauthOptions, {
  ...alepha.get(oauthOptions),
  firstPartyClients: [
    {
      clientId: "notes-mobile",
      clientName: "Notes for iPhone and Android",
      redirectUris: ["notes://auth/callback"],
    },
  ],
});
```

The app starts it from a button:

```typescript
import { NativeBrowserSignIn } from "@alepha/capacitor";

class SignIn {
  protected readonly browserSignIn = $inject(NativeBrowserSignIn);

  public start() {
    return this.browserSignIn.signIn({
      clientId: "notes-mobile",
      redirect: "/notes",
    });
  }
}
```

- The redirect is always `<scheme>://auth/callback`, with the scheme of the shell's config.
- `signIn` resolves once the browser is open. The `capacitor:auth:browserReturned` event says how it
  ended: `signedIn`, `cancelled` or `failed`.
- A callback the app did not ask for, one with another state, or one that comes more than 30 minutes
  later is refused.
- It works even when Android ends the app while the browser is in front.
- The session is an ordinary one: it refreshes and signs out as described above.

### The phone's own sign-in sheets

`NativeSignIn` signs in with the Apple or Google account of the phone, without leaving the app. The
person ends in the account the same provider gives them in a browser.

| Sheet  | iOS                                    | Android                                  |
| ------ | -------------------------------------- | ---------------------------------------- |
| Apple  | Apple's own sheet                      | None: use the browser                    |
| Google | Google's page in a sheet of the system | Credential Manager, with Google services |

Declare them in the config, with the client ids you created for this app at Google:

```typescript
capacitor({
  // ...
  signIn: {
    apple: true,
    google: {
      iosClientId: "123-ios.apps.googleusercontent.com",
      webClientId: "123-web.apps.googleusercontent.com",
    },
  },
});
```

- `apple` adds the "Sign in with Apple" entitlement at the next `sync`. The App ID needs that
  capability, and your Services ID must be grouped with the App ID: otherwise Apple gives the same
  person two accounts.
- `iosClientId` is an OAuth client of type iOS, for the app's `appId`.
- `webClientId` is the server's own `GOOGLE_CLIENT_ID`. Android asks for a token made for the server;
  an OAuth client of type Android, with the app's `appId` and the SHA-1 of its signing key, must exist
  in the same Google project. Google's libraries ship in the Android app only when this is set.

The server, whose realm has [`$authApple` or `$authGoogle`](/docs/guides-security-authentication),
takes the phone's tokens once it knows the app:

```bash
APPLE_NATIVE_CLIENT_IDS=com.example.notes
GOOGLE_NATIVE_CLIENT_IDS=123-ios.apps.googleusercontent.com,123-android.apps.googleusercontent.com
```

Then offer what the phone has, and keep the browser as the way that always works:

```typescript
import { NativeBrowserSignIn, NativeSignIn } from "@alepha/capacitor";

class SignIn {
  protected readonly sheets = $inject(NativeSignIn);
  protected readonly browser = $inject(NativeBrowserSignIn);

  /** `["apple", "google"]`, or fewer: what this phone has and the server takes. */
  public available() {
    return this.sheets.available();
  }

  public async start(provider: "apple" | "google") {
    const outcome = await this.sheets.signIn(provider, { redirect: "/notes" });
    if (outcome === "unavailable") {
      await this.browser.signIn({
        clientId: "notes-mobile",
        redirect: "/notes",
      });
    }
  }
}
```

- `signIn` resolves with `signedIn`, `cancelled` or `unavailable`, and rejects when the server refuses
  the person.
- Each token opens one session at most. A forged or expired token, one used before, or one made for
  another app is refused.
- With several server instances, set `REDIS_URL`: a used token is remembered in the cache, and the
  memory cache belongs to one process.
- Deleting the account revokes Apple's grant, as for a sign-in in a browser.
- An app built before you declared the sheets offers none, even with a live update: they are native
  code.

### Live channels

A `$channel` works in the shell as it does on the web. It connects to `apiUrl` instead of the page's own
origin, signed in with the session's token, which is read again at every reconnect. The token is offered
as a WebSocket subprotocol, so it never appears in a URL or an access log. A channel subscribed with a
`url` of its own on another host is left as it is, without the token.

### Files behind the session

An `<img src="/api/files/...">` cannot work in the shell: the path names nothing on the page's own
origin, and an element sends no token. Read the `src` through `useFileSource`, which is the URL
itself on the web and, in the shell, the file loaded with the session's token:

```tsx
import { useFileSource } from "alepha/react";

const Photo = (props: { fileId: string }) => {
  const src = useFileSource(`/api/files/${props.fileId}`);
  return <img src={src} alt="" />;
};
```

- `@alepha/ui` does it already in `FileImage`, `SessionImage`, `SessionVideo`, the avatars, the
  upload field, the lightbox and Markdown.
- A click on a link to a path under `/api/`, or on a download the page made itself, opens the phone's
  share sheet (`ShareProvider`), where the file is saved or opened in another app. Give the link a
  `download` or a `title`: it is the file's name there.
- From code, inject `FileSources`: `fetch(url)` requests a file with the session, `open(url, name)`
  offers it.
- Only a path under `/api/` of the config's `apiUrl` gets the token, always in a header.

### Boot and the offline screen

A phone often starts without a network. In the shell the router's first transition is bounded: when
the API gives no HTTP response, or nothing at all within 5000 ms, the app commits an offline screen
with a retry instead of a blank WebView. An HTTP error, a 500 included, is an error, not offline.
Retry runs the boot again, the session restore included, and lands on the normal, authenticated
flow once the API answers. A deep link that arrives while the offline screen is up does the same
for its own page. Nothing is cached and no write is queued.

The splash hides as soon as the first screen settles, healthy (a page, or the offline screen) or
failed; it never hides on a timer. As a backstop for a WebView whose JavaScript never got that far,
the generated config sets `launchAutoHide` after 8000 ms (the deadline plus 3000); an app that
raises `reactBootOptions.deadline` raises `plugins.SplashScreen.launchShowDuration` in `config` too.
The splash shows the icon on its background; with `icon.splash: "plain"` it is the background alone,
for an app that draws its own opening and starts it on the same colour.
When the app fails to start on a blank page, a plain message with a reload button is written into
the page.

## Native chrome

Inside the shell `<html>` carries `data-native="ios"` or `"android"`. The `@alepha/ui` stylesheet
scopes its native policy to it: no tap highlight, no rubber band past the page, no long-press
preview of links and images, and no selection on what is there to be pressed: buttons, tabs, menus,
links, labels, the sidebar and the top bar. A page's own text is still selected and copied, a link
inside Markdown included; `select-text` gives selection back anywhere else. Fields and editable text
keep their callout. Identifier fields (`email`, `url`, `username`, `tel`, one-time codes) turn off
auto-capitalisation, autocorrect and spellcheck.

**Safe areas.** The shell is edge to edge. Pad what must clear the notch, the status bar and the
home indicator with the opt-in utilities `pt-safe`, `pb-safe`, `pl-safe`, `pr-safe` and `px-safe`,
on an element of its own:

```tsx
<header className="pt-safe border-b">
  <div className="flex items-center gap-4 px-4 py-3">...</div>
</header>
```

They resolve to `var(--safe-area-inset-top, env(safe-area-inset-top, 0px))`: Capacitor's
`SystemBars` injects the variables on Android, because WebViews older than 140 misreport `env()`,
and iOS uses `env()`. Both are 0 in a browser, so the same markup serves the website.

**Status bar.** It follows the theme: `class="dark"` on `<html>` (what `ColorScheme` from
`alepha/react/ui` toggles) asks for light content. On an Android phone whose WebView is older than
140, the page stops at the system bars instead of running under them: the bars then take the
background colour of `#root`, or of `<body>`. The package ships the small Android plugin that paints
them, which `alepha capacitor sync` links. A shell built before it needs a new build.

**Back button.** Android's back button runs a chain: handlers registered on `BackButtonProvider`,
the last registered first, until one returns `true`; then the router's history when `canGoBack`;
then it exits the app. A cold start or a deep link is the root entry, so back from it exits. Close
an open overlay first with a handler:

```ts
import { BackButtonProvider } from "@alepha/capacitor";
import { $hook, $inject } from "alepha";

export class OverlayBackHandler {
  protected readonly back = $inject(BackButtonProvider);
  protected unregister?: () => void;

  protected readonly onReady = $hook({
    on: "ready",
    handler: () => {
      this.unregister = this.back.register(() => {
        const open = document.querySelector('[role="dialog"][data-open]');
        if (!open) return false;
        (document.activeElement ?? open).dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
        return true;
      });
    },
  });

  protected readonly onStop = $hook({
    on: "stop",
    handler: () => this.unregister?.(),
  });
}
```

**Swipe back on iOS.** A swipe from the edge of the screen goes back, or forward, through the
router's history. The package ships the small iOS plugin that turns the gesture on, which
`alepha capacitor sync` links. It pauses while a dialog, a sheet or a menu is open. An app
whose own gestures start at the edge turns it off:

```ts
capacitor({
  // ...
  config: { plugins: { SwipeBack: { enabled: false } } },
});
```

**Haptics, device, app state.** `HapticsProvider` (`impact`, `notification`, `selection`),
`DeviceProvider` (`info`), `AppStateProvider` (the `capacitor:app:stateChanged` event) and
`StatusBarProvider` are injectable anywhere; each is a no-op or a web fallback in a browser.

## Deep links

`notes://app/notes/42` opens `/notes/42`: the path after `app/` is a route, with its query and hash.
A link that launches the app becomes its first screen; one opened while it runs is pushed onto the
router; the same link reported twice is handled once; another app's scheme is ignored, and so is a
path with a `..` segment. `notes://auth/callback` is where a sign-in through the phone's browser returns. Universal
links and app links are not supported yet.

## Push notifications

Push goes through Firebase Cloud Messaging on both platforms, with
[`@capacitor-firebase/messaging`](https://github.com/capawesome-team/capacitor-firebase/tree/main/packages/messaging)
in the shell. The package does not install it: the app does.

```bash
npm install @capacitor-firebase/messaging
```

Download `google-services.json` and `GoogleService-Info.plist` from the Firebase console, put them
at the project root, and turn push on:

```ts
capacitor({
  // ...
  push: {},
});
```

`push: { androidConfig, iosConfig }` names other paths, from the project root. `alepha capacitor
sync` then:

- copies them to `android/app/google-services.json` and `ios/App/App/GoogleService-Info.plist`. A
  missing file is a warning, and its copy is skipped;
- adds `remote-notification` to `UIBackgroundModes` in `Info.plist`;
- creates `ios/App/App/App.entitlements` with `aps-environment` set to `development`, when there is
  no such file;
- adds the callbacks that forward the APNs token to `AppDelegate.swift`, and `LaunchTap`, which keeps
  the tapped notification that starts the app until Capacitor can take it: without it, that tap opens
  the app's first page. An `AppDelegate.swift` that already names `UNUserNotificationCenter` is left
  alone;
- names both files in the Xcode project: `App.entitlements` in the `App` target's **Code Signing
  Entitlements**, and `GoogleService-Info.plist` in its resources. A target that already signs with
  another entitlements file keeps it: put `aps-environment` in that one.

`GoogleService-Info.plist` is named only while it is in `ios/App/App`, because Xcode does not build
a target whose resource is missing: a `sync` without the file takes the entry out again.

`PushNotificationsProvider` is the app's side of it:

```ts check
import { PushNotificationsProvider } from "@alepha/capacitor";
import { $hook, $inject } from "alepha";
import type { NotificationDeviceController } from "alepha/api/notifications";
import { $client } from "alepha/server/links";

export class PushRegistration {
  protected readonly push = $inject(PushNotificationsProvider);
  protected readonly api = $client<NotificationDeviceController>();

  /**
   * Call it once somebody is signed in.
   */
  public async enable(platform: "ios" | "android"): Promise<void> {
    if (!this.push.isAvailable()) return;
    if ((await this.push.requestPermissions()) !== "granted") return;

    const token = await this.push.getToken();
    if (token) {
      await this.api.registerNotificationDevice({ body: { token, platform } });
    }
  }

  protected readonly onTap = $hook({
    on: "capacitor:push:tapped",
    handler: ({ notification }) => {
      // notification.href is the path the template named
    },
  });
}
```

`isAvailable()` is `false` in a browser and in a shell built without the plugin, and every method is
then a no-op. The provider also has `checkPermissions`, `deleteToken`, and one listener per event
(`onTokenRefresh`, `onNotificationReceived`, `onNotificationTap`), each returning its own
unsubscribe function. The same events are hooks:

| Hook                            | Payload                       | When                                          |
| ------------------------------- | ----------------------------- | --------------------------------------------- |
| `capacitor:push:tokenRefreshed` | `{ token }`                   | the device has a new token: register it again |
| `capacitor:push:received`       | `{ notification }`            | a notification arrives while the app is open  |
| `capacitor:push:tapped`         | `{ notification, actionId? }` | somebody taps one                             |

`notification` is `{ id?, title?, body?, data, href? }`. In specs, substitute
`MemoryPushNotificationsProvider`.

### The number on the icon

On iOS a push can carry a number for the app's icon (`badge` in the template's `push` block), and the
app keeps it right while it is open with `BadgeProvider`, once
[`@capawesome/capacitor-badge`](https://github.com/capawesome-team/capacitor-plugins/tree/main/packages/badge)
is installed:

```bash
npm install @capawesome/capacitor-badge
```

`badge.set(3)` puts the number, `badge.set(0)` takes it away. It never asks for a permission: the one
for notifications covers it, and without it nothing is shown. Set `Badge: { persist: false }` in the
`plugins` of the Capacitor configuration, or a launch puts back the app's own last number over the one
a push brought since. On Android, `isAvailable()` is `false`: launchers show a dot of their own. In
specs, substitute `MemoryBadgeProvider`.

The server's half (the `push` block of a template, the device registry and the Firebase credentials)
is [the push channel](/docs/guides-features-notifications#14-the-push-channel).

## Develop on a device

```bash
npx alepha capacitor dev android
npx alepha capacitor dev ios --target <device-id>
```

`dev` serves the app from the Vite dev server with hot reload, inside the native shell, through
`cap run --url`. It picks the target (`--target`, or the only one there is) and the address the device
reaches this machine on: `localhost` for a simulator or an emulator (Android gets an `adb reverse`,
kept alive while the run lasts), the single LAN IPv4 for a phone. With several plausible addresses
(a VPN, a second network) it refuses with the list; `--host` settles it. `--api` names the API
instead of `apiUrl`; with neither, the dev server is the API.

Loading plain HTTP from the dev server needs development exceptions that a release must not
inherit, and `dev` sets them for the run:

- on an iOS phone, `NSAllowsLocalNetworking` in `Info.plist`;
- on Android, when the app declares a network security config, a `domain-config` allowing cleartext
  to the dev host. `cap run --url` also allows cleartext in that config, or in one it creates, and
  declares the local network permission in `AndroidManifest.xml` for the Gradle build.

`dev` records the originals in `.capacitor-dev.json` and puts them back on exit, on Ctrl+C and when
the launch fails. It also takes out of the checked-in Android files what `cap run` added to them,
when that is stopped before the app runs. A crash cannot restore anything: the next `sync` or
`build` refuses while the journal exists, and `alepha capacitor dev --restore` puts the files back.

A build also refuses the exceptions themselves, with or without the journal. The journal is
gitignored and the native projects are checked in, so this is what stops a run's edit that gets
committed from shipping out of CI.

The dev server answers every page with the shell's empty document, as the bundled app has it: the
session is in the WebView, where a server render cannot see it. Pages, their guards and their loaders
all run in the app.

No `sync` is needed first: on a fresh checkout `dev` writes `capacitor.config.ts` and a placeholder
web directory, which the next `sync` replaces. What Xcode and Gradle write under `ios/` and
`android/` does not restart the dev server.

## Build a binary

```bash
npx alepha capacitor build android            # a debug APK
npx alepha capacitor build ios                # a simulator .app
npx alepha capacitor build ios --device       # a phone, signed with iosTeamId
npx alepha capacitor build android --release  # a signed AAB (--android-release-type APK)
npx alepha capacitor build ios --release      # an IPA, exported for debugging
npx alepha capacitor open ios                 # Xcode
```

`cap sync ios` rewrites the `Package.swift` of every plugin to point at the app being synced. When a
plugin is a package of your own workspace, that file is source: `build` and `dev` put it back once
the app is compiled, and after a Ctrl+C the next one does. After a plain `sync` it stays rewritten,
because Xcode needs it to build, and the command names it: do not commit it. The next `build` or
`dev` for iOS puts it back.

`build` always syncs first, then compiles. A debug build installs without any store. A release
build uses explicit signing. On Android it goes through `cap build android`, with a keystore named by
`CAPACITOR_ANDROID_KEYSTORE_PATH`, `CAPACITOR_ANDROID_KEYSTORE_PASSWORD`,
`CAPACITOR_ANDROID_KEY_ALIAS` and `CAPACITOR_ANDROID_KEY_PASSWORD` (passed as arguments, through no
shell on macOS and Linux, while on Windows every command runs through `cmd.exe`; masked in logs). On
iOS it runs `xcodebuild archive`, then `xcodebuild
-exportArchive` with a generated `ExportOptions.plist`, both with `-allowProvisioningUpdates` so Xcode
creates the team's certificate and profile when they are missing (`cap build ios` cannot pass that
flag). The IPA is exported with `--export-method`, `debugging` by default, never a store export
unless asked. Nothing is uploaded to a store.

Every successful build appends a record to `capacitor.builds.json` (checked in): app id, platform,
variant, the build number read from the native project (`CURRENT_PROJECT_VERSION`,
`versionCode`), a fingerprint of the native inputs, the signing and the artifact's digest. A build
number already recorded from other native inputs is refused before anything compiles: bump it.

The fingerprint counts the native project's own files, the version of Capacitor and of each plugin,
and the app's identity. `@alepha/capacitor` is counted by its native files for the platform, not by
its version: upgrading Alepha asks for a new binary only when that native code changed. Where a
plugin is installed does not count either.

A build recorded with `@alepha/capacitor` 1.8.0 names that version instead of its native files. It
still counts as long as the package's native files are those 1.8.0 had and nothing else moved, the
plugins' folders included. Builds recorded with an earlier version cannot be compared with the project
as it is now: they stay in the file, but `release` refuses until you bump the build number, build and
distribute one new binary. This is needed once.

Before syncing, a build also refuses development residue: a `server.url`, `NSAllowsArbitraryLoads`,
`NSExceptionDomains` or `NSAllowsLocalNetworking` in `Info.plist`, `usesCleartextTraffic="true"` in
the manifest, the `ACCESS_LOCAL_NETWORK` permission live reload adds there under a
`capacitor:local-network` comment, and cleartext or user certificate authorities outside the
`debug-overrides` of the network security config the manifest names with
`android:networkSecurityConfig`. An app that declares `ACCESS_LOCAL_NETWORK` itself, without that
comment, is not refused.

An app that talks to devices on the local network ships `NSAllowsLocalNetworking` on purpose, and in
`Info.plist` that reads the same as what a dev run leaves. Add the key yourself and set
`capacitor({ iosLocalNetworking: true })`: a build then lets that key through, and no other.

A Capacitor plugin counts in the fingerprint whether the app lists it in `dependencies` or in
`devDependencies`: `cap sync` links both into the binary. `@alepha/capacitor` 1.8.0 and earlier left
out those in `devDependencies`, and their records do not say which version of the plugin a binary
holds. An app with such a plugin is asked for one new build: bump the build number, build and
distribute it, and `release` works again.

## Variants

One codebase can ship several installable apps, a generic one and branded builds:

```ts
capacitor({
  appId: "com.example.notes",
  appName: "Notes",
  scheme: "notes",
  icon: { source: "assets/icon.svg" },
  variants: {
    acme: {
      appId: "com.example.notes.acme",
      appName: "Acme Notes",
      scheme: "acmenotes",
      apiUrl: "https://notes.acme.example",
      icon: { source: "assets/acme.svg", background: "#0F172A" },
    },
  },
});
```

A variant overrides identity keys of the base: `appId`, `appName`, `scheme`, `apiUrl`, `icon`,
`iosTeamId`, `env`. App ids and schemes must be unique, and a variant icon needs a base icon.

Once a variant exists, every command names the one it works on, the base included, and refuses
without it:

```bash
npx alepha capacitor build android --variant acme
npx alepha capacitor build android --variant base
```

There is one pair of native projects. A command first writes the selected identity into it: the
bundle id, the display name, the URL scheme, `applicationId` and the identity strings, the icons and
splash. `release` and `sync --web-only` do not, and leave it as it is. The writer owns those
settings only, refuses a project it does not recognise (a second
target, URL types of your own, product flavors) before writing anything, and puts every file back
when a switch fails. Switching x, then y, then x leaves the files byte for byte as they were. Each
variant's shell builds into `dist-capacitor/<variant>/`, and its build records carry its name. One
command runs at a time per project.

## HTTPS for a phone

A bundled app calls its API over HTTPS: its own origin is secure, so Android blocks a plain `http://`
API as mixed content and iOS App Transport Security refuses it. To test against a backend on your
machine:

1. Make a certificate with [mkcert](https://github.com/FiloSottile/mkcert) naming the machine's LAN
   address (and `localhost` for simulators and `adb reverse`).
2. Serve the app's workerd build with `wrangler dev --local-protocol https` and that certificate.
   The Alepha server itself has no TLS listener.
3. Trust mkcert's root on each device: `mkcert -CAROOT` prints the folder holding `rootCA.pem`.
   - **iOS phone:** install `rootCA.pem` as a profile (Settings > General > VPN & Device
     Management), then turn on full trust (Settings > General > About > Certificate Trust
     Settings).
   - **iOS simulator:** `xcrun simctl keychain <udid> add-root-cert "$(mkcert -CAROOT)/rootCA.pem"`.
   - **Android:** copy `rootCA.pem` to the device and install it in Settings > Security >
     Encryption & credentials > Install a certificate > **CA certificate**. Apps ignore user CAs
     unless their network security config trusts them; trust them in `debug-overrides` only, so a
     debug build honours the root and a release never does.

No cleartext exception is involved, so the network rules under test are the release ones.

## Live updates

A shipped binary can take a new web layer (the HTML, JavaScript, CSS and assets it runs) from the
app's own server, without a store release. Native code never changes this way: a new plugin, a
native setting or a new build number still goes through a build and a store.

Three entries carry it, on top of `@alepha/capacitor`:

| Entry                         | Where it runs                       | What it does                                                   |
| ----------------------------- | ----------------------------------- | -------------------------------------------------------------- |
| `@alepha/capacitor/ota`       | the browser entry, inside the shell | asks the server, downloads, applies, acknowledges              |
| `@alepha/capacitor/ota-api`   | the server                          | stores bundles, picks each device's bundle, signs its download |
| `@alepha/capacitor/ota-admin` | the admin, beside `AdminRouter`     | channels, rollout, kill switch, rollback, device overrides     |

The device side is [`@capgo/capacitor-updater`](https://capgo.app/docs/plugin/), pinned, in
manual mode and pointed at your server: no Capgo account and no hosted service are involved.

```mermaid
sequenceDiagram
  participant Pub as alepha capacitor release
  participant API as Your server, ota-api
  participant Admin as ota-admin
  participant App as Device, ota
  Pub->>API: upload the bundle, sealed with the signing key
  Admin->>API: set the rollout, promote, kill
  App->>API: check, with its build and channel
  API-->>App: its bundle, as a signed link
  App->>App: download, apply on the next background
  App->>App: healthy first screen acknowledges, else rolls back
```

### Set it up

```bash
npx alepha capacitor init --ota
```

On top of `init`, it:

- adds `ota: { publicKey: "ota-public.pem" }` to `capacitor({ ... })`;
- registers `AlephaCapacitorOtaApi` in `src/main.server.ts`, and `AlephaCapacitor` then
  `AlephaCapacitorOta` in `src/main.browser.ts`;
- adds `OtaAdminRouter` beside `AdminRouter` when the app has an admin, and nothing otherwise;
- installs the updater and links it into the native projects;
- mints the publisher's key pair: `ota-public.pem`, committed, and `.ota/signing-key.pem`, mode
  0600 and gitignored;
- adds `OTA_DOWNLOAD_SECRET=` to `.env.example`.

Every edit is planned first: a file it does not recognise (an entry that does not build its
container the scaffold's way, a config without one `capacitor({ ... })` call) refuses the whole run
with the change to make by hand, and nothing is written. A second run changes nothing, and keys are
never minted again over an existing private key.

Then, once, in the admin's **Live updates** page: register the app with the content of
`ota-public.pem`, create an API key with the `ota:release` permission, and list that key on the
app. Nothing grants OTA permissions on its own: `ota:read`, `ota:manage` and `ota:release` go to
the roles that need them.

### Who holds which key

| Secret                 | Held by                                                             | Never in                 |
| ---------------------- | ------------------------------------------------------------------- | ------------------------ |
| `.ota/signing-key.pem` | whoever publishes, as `OTA_SIGNING_KEY` (a CI secret)               | the app, the server, git |
| `OTA_API_KEY`          | whoever publishes: an API key with `ota:release`, listed on the app | the app, the server      |
| `OTA_DOWNLOAD_SECRET`  | the server, set in every environment                                | the app, the publisher   |
| `ota-public.pem`       | everyone: it ships in the native config                             | (public)                 |

Bundles use Capgo's v2 encryption: the archive is encrypted with a fresh AES key, and that key and
its checksum are encrypted with the publisher's private key. The checksum holds two SHA-256, the
plain archive's and the encrypted file's, which updater 9 requires: a bundle published by an older
`@alepha/capacitor` signs the first alone, and every device refuses it. A device opens them with the
public key in its native config and refuses a bundle sealed with another key, altered, or carrying
another bundle's checksum. The server opens each upload with the same public key before accepting
it, so a bundle the devices would refuse never reaches them.

### Publish

```bash
OTA_SIGNING_KEY=.ota/signing-key.pem OTA_API_KEY=<key> \
  npx alepha capacitor release android --channel production
```

`release` builds the shell, seals it and uploads it to `ota-api` on the app's `apiUrl` (or
`capacitor({ ota: { url } })`). `--rollout` sets the share of devices that take it, 10 percent by
default; `--variant` names the variant once there are any. An upload that fails on the network or
with a 5xx is retried with the same release id, so a retry never publishes twice.

A release is numbered `<version>-<timestamp>`: `package.json`'s version, or the native project's own
(`MARKETING_VERSION`, `versionName`) when that one is higher. Updater 9 refuses a bundle numbered
below the installed app, so an app whose `package.json` stays at `0.0.0` publishes
`1.0.0-<timestamp>` on a native `1.0`.

`--dry-run` stops before uploading and leaves the release in
`dist-capacitor/ota/<version>-<platform>/`: `bundle.zip`, the encrypted archive, and
`manifest.json`, which describes it. The admin's upload takes those two files, so a release sealed
on one machine can be published from the browser. The browser never sees the private key: it only
uploads what was sealed already.

A release refuses, before sealing anything:

- a native project with no recorded build (`capacitor.builds.json`), or one that changed since its
  recorded builds: no shipped binary could run that web layer, so bump the build number and build
  again;
- development residue that would ship, such as a `server.url`;
- a signing key that is not the private half of `ota-public.pem`;
- a symlink in the shell.

### Which bundle a device gets

A bundle carries the exact native build numbers it was sealed for and a fingerprint of the native
project, never a minimum version. A device whose build no bundle lists is told it is blocked, and
keeps what it runs.

Each channel (`production` to begin with) holds one cohort per platform and native fingerprint:
an `active` bundle, the share of devices that take it, and a `fallback` for the others. A device's
place in the rollout is a stable hash of the app, the channel and the device, so raising the
rollout only adds devices. From the admin:

- **Rollout**: change the share of a cohort's devices that take `active`.
- **Promote** an older bundle, or **roll back** to one: it becomes `active` again.
- **Kill** a bundle: no device is sent it any more, and devices fall back to the cohort's
  `fallback`. With no usable fallback, a device running the killed bundle returns to the web layer
  built into its binary.
- **Device overrides** pin one device to a bundle or a channel, for support or a tester.

A device may move itself to a channel marked self-assignable (`OtaProvider.setChannel("beta")`);
every other channel is an operator's choice. Download links are signed with
`OTA_DOWNLOAD_SECRET` and expire after ten minutes. The newest 10 bundles of each cohort are kept,
along with every bundle a cohort, an override or a live link still names.

### On the device

`AlephaCapacitorOta` is inert in a browser, in a `dev` shell, and in a shell built without
`capacitor({ ota })`, and says why in the log.

- **Checks** run at boot, on every return to the foreground, and every ten minutes while the app
  stays in front, one at a time. A failed check backs off.
- **A new bundle downloads in the background and applies on the next background or restart**, never
  as a reload in front of the user.
- **Acknowledgment.** A bundle counts as healthy once its first screen settles healthy, and the
  device then tells the updater so. A first screen that fails is never acknowledged, and the
  updater puts the previous web layer back by itself: the readiness timeout is 10 seconds, and on
  Android the rollback came about 30 seconds after the switch in testing. A bundle the device
  rolled back from is never downloaded again on that device.
- **Offline is healthy.** The local "server cannot be reached" or "taking too long" screen counts
  as a healthy first screen: an unreachable or stalled API never rolls a good bundle back, and the
  session is kept. Retry takes the app back to its routes once the API answers.
- **The kill switch reaches a device at its next contact.** A killed bundle that is downloaded and
  waiting is withdrawn by the next check; one already running gives way on the next background
  after a check. A device that stays offline keeps what it has.

### Apple and Google

Live updates change interpreted code only, which is what both stores allow; Apple's guideline 2.5.2
draws the line (see [App Store and Play Store](#app-store-and-play-store)). Ship fixes and content
this way, and features through the stores.

## App Store and Play Store

This package builds and signs binaries; it does not submit them, and nothing it does guarantees
approval. Read the [App Store Review Guidelines](https://developer.apple.com/app-store/review/guidelines/)
before submitting: 4.2 (minimum functionality) is about the experience the app gives, not about how
its views are built, and 4.8 asks an app offering third-party sign-in to also offer an equivalent
privacy-preserving option, with listed exceptions. A password sign-in alone is not third-party
sign-in. An app that offers Google can offer [Apple's sheet](#the-phones-own-sign-in-sheets) beside it. The
[`cap build` reference](https://capacitorjs.com/docs/cli/commands/build) covers the signing options
the Android release build uses.

Live updates (`alepha capacitor release`) replace the web layer only, the HTML, JavaScript, CSS and
assets the binary already runs, never its native code. Guideline 2.5.2 allows interpreted code
that does not change the app's primary purpose, features or functionality, nor add a store or
bypass review: use them for fixes and content, and ship features through the stores. That is the
intended use, not a promise of approval.

## Not yet

Universal links and app links are future work, and so are delta live updates and a hosted update
service.
