# $client

## Import

```typescript
import { $client } from "alepha/server/links";
```

## Overview

Create a type-safe client for a controller, in this app or in another one.

A scope naming a `hostname` reaches a remote Alepha app, resolving against
that app's own `/api/_links` registry rather than anything local, so it
works from a CLI, a worker or a script that hosts no actions of its own.
Register `AlephaServerLinksClient` in such a process: it carries this
primitive and nothing that serves.

The type still comes from `import type`, which is free and fully erased -
but the controller's source has to be reachable. Alepha does not generate
clients; for a consumer with no source access, serve OpenAPI through
`alepha/server/swagger` and let a dedicated tool read it.

⚠️ A remote client offers **actions only**. `$sse` is dropped from its type
and refused by name at call time.

⚠️ `/api/_links` answers any caller with the anonymous action surface - that
is how a browser bootstraps before login. `$secure` actions are pruned from
it, but the names, paths and methods of unsecured ones are public.

For the boundary against `$remote`, see that primitive's own note.

## Examples

```ts
const lore = $client<QualityController>({
  hostname: "https://lore.example.com",
  authorization: () => `Bearer ${this.env.LORE_API_KEY}`,
});

await lore.pushQualityRun({ params: { projectId }, body: run });
```
