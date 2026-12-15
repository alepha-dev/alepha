# Offline

`$serviceWorker` makes a built app reopen with no network after a first visit,
with its signed-in user. You add one line to a router.

```typescript check
import { $serviceWorker } from "alepha/react/offline";

class AppRouter {
  offline = $serviceWorker();
}
```

It serves two files, both prerendered by the build:

| Path        | What it is                                                                     |
| ----------- | ------------------------------------------------------------------------------ |
| `/sw.js`    | The service worker. Its code is the framework's; its bytes carry the build id. |
| `/sw-shell` | The app's document with an empty root, which boots the app in the browser.     |

The browser registers the worker once the page has loaded, under the app's base,
in a secure context only (`https`, or `localhost`). A page of yours cannot claim
either path: the app refuses to start.

## What the worker does

| Request                                         | Online                         | Offline                          |
| ----------------------------------------------- | ------------------------------ | -------------------------------- |
| A navigation (a page load, a reload)            | the server's page              | the shell, which renders the URL |
| A hashed file (`entry.*`, `chunk.*`, `asset.*`) | the cache, else the network    | the cache                        |
| Any other GET under the base                    | the network, kept if it may be | the kept copy                    |

A response is kept only when it may be: a `200`, with no `Set-Cookie`, no
`no-store` or `private` in its `Cache-Control`, and no `Vary` on `Cookie` or
`Authorization`. A logout, or a page saying another user (or nobody) is signed
in, has the worker drop every kept response but the build's own files.

## What is kept

- The shell, `config.js` when the app has browser variables, and the files the
  shell loads, all installed with the worker.
- Every hashed file a visit loads: the entry and the lazy chunks of the pages
  you opened.
- **The signed-in user and the API links**, in `localStorage`. Each page the
  server renders says who is signed in, nobody included, and the browser keeps
  that user or forgets it; a sign-in keeps the new one, a logout forgets it. On a
  boot from the shell, the user is put back before the first page renders, so a
  page that needs a sign-in opens for the user who opened it last.

**Never a token.** The session stays in its cookie, which the page cannot read.
Offline, the app knows who you are; it can ask the server nothing until the
network is back.

## What is never touched

The worker answers none of these, online or offline:

- anything but a `GET`;
- another origin;
- the API (its prefix, `/api` by default);
- `/oauth/`, `/.well-known/` and `/health`;
- any route whose first segment starts with `_` (`/_auth/...`).

## Known limits

Offline, a page opens only when everything it needs is on the device. Two cases
land on the router's offline screen instead, with a retry button:

- **A page never opened online.** Its code was never loaded, so it is nowhere.
- **A page whose loader calls the API.** The API is never answered offline.

The offline screen replaces the page; the browser never reloads into its own
error page.

⚠️ **Safari evicts a site's storage** (the worker's cache and `localStorage`
alike) after days without a visit. The next visit online installs everything
again; until then, the app does not open offline.

## Deploys

Each build gives `/sw.js` new bytes, and the browser checks it on every
navigation, never from its HTTP cache. A new worker installs the new shell and
files, then deletes what the previous build kept. A tab open across a deploy
keeps the code it loaded until it reloads.

## `alepha dev`

No worker is registered under `alepha dev`: nothing a build made exists to be
kept. Its `/sw.js` answers a worker that removes itself, so a worker a build left
on the same origin (the same `localhost` port) is gone at the next visit.

## Turning it off

`offlineOptions.enabled` set to `false` registers no worker and keeps no user,
and `/sw.js` answers the worker that removes itself. `@alepha/capacitor` (in a
native shell) and `@alepha/desktop` turn it off on their own: their apps are on
the device already.

```typescript
import { $hook, $inject, Alepha } from "alepha";
import { offlineOptions } from "alepha/react/offline";

class OfflineSwitch {
  alepha = $inject(Alepha);

  onConfigure = $hook({
    on: "configure",
    handler: () => {
      this.alepha.store.set(offlineOptions, { enabled: false });
    },
  });
}
```

## Your own handlers: `importScripts`

`importScripts` loads plain files of `public/` at the top of the worker, for
listeners of your own. A file that fails to load fails the install, which the
browser tries again at the next visit.

```typescript
import { $serviceWorker } from "alepha/react/offline";

class AppRouter {
  offline = $serviceWorker({ importScripts: ["/sync-worker.js"] });
}
```

A Background Sync handler that sends what the page queued once the network is
back:

```js
// public/sync-worker.js
self.addEventListener("sync", (event) => {
  if (event.tag === "outbox") {
    event.waitUntil(sendOutbox());
  }
});
```

The page asks for it with `registration.sync.register("outbox")`.

### From TypeScript

An entry ending in `.ts` or `.mts` is a source file under the project root instead. The build bundles it, with everything it imports, into one classic script in `public/` named after its content (`asset.<hash>.js`, cached as immutable), and the worker loads that file. So the handler shares the app's own constants instead of copying them:

```typescript
// src/sw/sync.ts
import { OUTBOX_TAG } from "../outbox.ts";

declare const self: ServiceWorkerGlobalScope;

self.addEventListener("sync", (event) => {
  if (event.tag === OUTBOX_TAG) {
    event.waitUntil(sendOutbox());
  }
});
```

```typescript
class AppRouter {
  offline = $serviceWorker({
    importScripts: ["src/sw/sync.ts", "/push-worker.js"],
  });
}
```

The script runs in the worker, so it imports nothing that needs the page: no React, no DOM. A missing entry fails the build. Under `alepha dev` no worker is registered, so nothing is bundled.

⚠️ `sync` fires in Chromium browsers only. Firefox and Safari have no Background
Sync: send the queue from the page when it is back online instead.
