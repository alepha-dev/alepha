# Alepha - React Offline

## Installation

Part of the `alepha` package. Import from `alepha/react/offline`.

```bash
npm install alepha
```

## Overview

An Alepha app that reopens with no network, signed in, after a first visit.

Exposes the `$serviceWorker` primitive: a service worker whose code is
fixed in the framework and whose bytes carry the build id, and the shell it
boots the app from when there is no network.

## API Reference

### Primitives

- [`$serviceWorker`](/docs/reference-primitives-$serviceworker) - Make the app reopen with no network, signed in, after a first visit.

### Providers

- [`OfflineServerProvider`](/docs/reference-providers-offlineserverprovider) - The server side of `$serviceWorker` that is not a route.
