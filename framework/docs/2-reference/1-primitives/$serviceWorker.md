# $serviceWorker

## Import

```typescript
import { $serviceWorker } from "alepha/react/offline";
```

## Overview

Make the app reopen with no network, signed in, after a first visit.

Serves `/sw.js`, a service worker whose code is fixed in the framework and
whose bytes carry the build id, so every deploy installs a new worker; and
`/sw-shell`, the app's document with an empty root. The worker installs
the shell and its files, keeps the hashed files a visit loads, and answers a
navigation that gets no network with the shell, which boots the app and
renders the URL in the browser. The signed-in user is kept on the device
(never a token), so a guarded page opens offline too.

Never touched by the worker: anything but a GET, another origin, the API,
`/oauth/`, any route whose first segment starts with `_`, `/.well-known/` and
`/health`. A page never opened online, or one whose loader calls the API,
shows the offline screen when there is no network.

Both files are prerendered by the build. `alepha dev` registers no worker,
and its `/sw.js` removes any worker a build left on the same origin.

## Options

| Option          | Type       | Required | Description                                                                                                           |
| --------------- | ---------- | -------- | --------------------------------------------------------------------------------------------------------------------- |
| `importScripts` | `string[]` | No       | Plain files of `public/` loaded at the top of the worker, for handlers of the app's own (a `sync` or `push` listener) |

## Examples

```ts
import { $serviceWorker } from "alepha/react/offline";

class AppRouter {
  offline = $serviceWorker();
}
```
