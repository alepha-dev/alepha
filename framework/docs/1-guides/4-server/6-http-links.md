# HTTP Links

Alepha's link system provides type-safe cross-service communication through `$client` and `$remote`. The same API works for local calls (in-process), remote calls (HTTP), and browser-to-server calls.

## $client: Type-Safe Action Proxy

`$client<T>()` creates a proxy object that mirrors the actions of a controller class. Property access on the proxy returns virtual actions that can be called like functions.

```typescript check
import { z } from "alepha";
import { $action } from "alepha/server";
import { $client } from "alepha/server/links";

class ProductController {
  getProduct = $action({
    method: "GET",
    path: "/products/:id",
    schema: {
      params: z.object({ id: z.uuid() }),
      response: z.object({ id: z.uuid(), name: z.text(), price: z.number() }),
    },
    handler: async ({ params }) => {
      return { id: params.id, name: "Keyboard", price: 49 };
    },
  });
}

class OrderService {
  products = $client<ProductController>();

  createOrder = $action({
    method: "POST",
    path: "/orders",
    schema: {
      body: z.object({ productId: z.uuid(), quantity: z.integer() }),
      response: z.object({ product: z.text(), total: z.number() }),
    },
    handler: async ({ body }) => {
      // Type-safe call: params type is inferred from ProductController.getProduct
      const product = await this.products.getProduct({
        params: { id: body.productId },
      });
      return { product: product.name, total: product.price * body.quantity };
    },
  });
}
```

### Local vs Remote Resolution

When the target action exists in the same process, `$client` calls the handler directly with no HTTP overhead. When the action is on a remote service, it makes an HTTP request. This is transparent to the caller.

## Calling a Remote Alepha App

Give the scope a `hostname` and `$client` resolves against **that app's** action registry instead of anything local. Nothing else is needed: the calling process registers no actions, declares no routes and binds no port.

```typescript check
import { $env, z } from "alepha";
import { $action } from "alepha/server";
import { $client } from "alepha/server/links";

// The remote app's controller. In a real consumer this is an `import type`
// away - the type is erased at build time, so it costs nothing at runtime,
// but the source does have to be reachable from the caller.
class QualityController {
  pushQualityRun = $action({
    method: "POST",
    path: "/projects/:projectId/quality",
    schema: {
      params: z.object({ projectId: z.text() }),
      body: z.object({ coverage: z.number() }),
      response: z.object({ id: z.text() }),
    },
    handler: async ({ params, body }) => {
      return { id: `${params.projectId}:${body.coverage}` };
    },
  });
}

class CoverageReporter {
  env = $env(
    z.object({
      LORE_URL: z.text({ default: "https://lore.example.com" }),
      LORE_API_KEY: z.text({ default: "" }),
    }),
  );

  lore = $client<QualityController>({
    hostname: String(this.env.LORE_URL),
    authorization: () => `Bearer ${this.env.LORE_API_KEY}`,
  });

  push = async (projectId: string, coverage: number) => {
    await this.lore.pushQualityRun({
      params: { projectId },
      body: { coverage },
    });
  };
}
```

Register `AlephaServerLinksClient` rather than `AlephaServerLinks` in such a process. It carries `$client`, `LinkProvider` and the HTTP client, and nothing that serves.

```typescript
import { Alepha } from "alepha";
import { AlephaServerLinksClient } from "alepha/server/links";

const alepha = Alepha.create()
  .with(AlephaServerLinksClient)
  .with(CoverageReporter);
```

### The credential

`authorization` takes a string or a thunk, and the thunk is awaited **per request** - a refreshing token is the reason it is accepted at all, and a client that resolved it once would work until the token expired and then fail for good.

It is sent with the registry fetch as well as with the calls, and that is not an optimisation. `/api/_links` prunes every action the caller may not invoke, so an anonymous fetch omits each `$secure` one and the call fails with `Action <name> not found` for a route that plainly exists and that you are plainly allowed to call.

Header precedence, weakest first:

| Source                             | Beats                         |
| ---------------------------------- | ----------------------------- |
| the ambient incoming request (ALS) | nothing - it only fills a gap |
| scope `headers`                    | ALS                           |
| scope `authorization`              | scope `headers`               |
| per-call `options.request.headers` | everything                    |

`authorization` is accepted without a `hostname`, and is applied wherever a request is actually made - which means it is **inert when the link resolves to a local handler**, because there is no request to carry it.

### What a remote client does not reach

- **`$sse`**. It is dropped from the type of a client whose scope names a host, and refused by name at call time for one the type cannot narrow.
- **Anything the source is not reachable for.** The type comes from `import type`, so the controller's source has to be on disk. Generating types from `/api/_links` for a consumer with no source access is deliberately out of scope - see _No generated clients_ below.

### The registry is cached per host, per caller

One fetch per host, held for five minutes (`remoteRegistryTtl` on the links options atom) and then revalidated - the endpoint emits an ETag, so an expired entry costs a 304 rather than a payload. Two hosts are held independently; neither evicts the other. The cache key is the host plus a hash of the headers that identify you to it, never the credential itself, so one caller's registry is never served to another.

If the registry cannot be fetched, the failure says so and names the host. It does not fall back to an empty registry, which would report `Action not found` for a server that is merely down.

### `/api/_links` is public

The registry endpoint answers **any** caller, authenticated or not, with the anonymous action surface. That is how the browser bootstraps before login, and it is not new - but a remote client makes it a surface you rely on deliberately, so it is worth stating rather than discovering: the names, paths and methods of your unsecured actions are public.

Actions behind `$secure` are pruned from an anonymous response, and are listed under `restricted` only for callers who have authenticated.

### No generated clients

Alepha does not and will not generate API clients. The type-safe path is `import type`, and for consumers outside TypeScript the answer is `alepha/server/swagger`, which serves an OpenAPI document that a dedicated codegen tool can read. That is a standing principle, not a gap waiting to be filled.

The reverse case, an Alepha app calling an API that is not Alepha, has a recipe of its own: a service over `HttpClient` with a schema per response, a `$proxy`, and a test double. See [In Front of a Third-Party API](/docs/guides-server-third-party-api).

## Virtual Actions

Each property on a `$client` proxy returns a `VirtualAction` with these methods:

| Method                 | Description                                                                                                                                |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `action(config)`       | Default call. Local-first - calls the handler directly if available, otherwise HTTP.                                                       |
| `action.run(config)`   | Same as calling the action directly. Local-first.                                                                                          |
| `action.fetch(config)` | Always makes an HTTP request, even if the action is local. Resolves to `{ data, status, statusText, headers }` rather than the data alone. |
| `action.can()`         | Returns `true` if the current user has permission to call this action.                                                                     |

```typescript
// Direct call (local-first)
const product = await this.products.getProduct({ params: { id } });

// Force HTTP
const { data } = await this.products.getProduct.fetch({ params: { id } });

// Permission check
if (this.products.getProduct.can()) {
  // user has access
}
```

### What `can()` actually asks

`can("getProduct")` is "is this action in the registry the server sent me". The
server prunes an action whose `$secure` permissions the caller's roles do not
carry, so the answer is **application scope**: the same for every project, team
or workspace the viewer can open.

For an application where a member's powers vary per resource, that is only half
the question, and the missing half is the one that decides whether a button
renders. `ScopeGrantsProvider` is where the other half goes:

```typescript
import { $inject, Alepha } from "alepha";
import { ScopeGrantsProvider } from "alepha/server/links";

import { currentProjectAtom } from "./atoms/currentProjectAtom.ts";

class ProjectScopeGrants extends ScopeGrantsProvider {
  protected readonly alepha = $inject(Alepha);

  public override current(): readonly string[] | undefined {
    return this.alepha.store.get(currentProjectAtom)?.permissions;
  }
}

alepha.with({ provide: ScopeGrantsProvider, use: ProjectScopeGrants });
```

`can(action)` is then: in the registry (unchanged) **and**, when a scope
answers, every permission that action requires is in the scope's set. Each
action's permissions travel in the registry itself (`permissions` on the action
entry, filled from its `$secure` options, `$owns({ requires })` included), so no
screen ever repeats a permission string. They are static per action rather than
per user, so they cost nothing per request and leak nothing: the caller can
already see the action.

The call is **synchronous** because it runs during render on both sides of
hydration. The scope's permission set is therefore something the page's loader
has already put on an atom - this reads it, it does not fetch.

⚠️ `undefined` and `[]` are different answers. `undefined` means "not inside a
scope", so nothing is narrowed; `[]` means "inside one, holding nothing", which
hides every action that names a permission. Returning `[]` for a page outside
any scope blanks the whole UI.

⚠️ `can("group:name")` - a string with a colon - is a different question
entirely: it asks about the caller's application permissions, not about an
action, and a scope never touches it.

## $remote: Remote Service Access

`$remote` defines a connection to an external service. Use it when services run as separate deployments.

> **`$remote` or `$client({ hostname })`?** They overlap, and picking the wrong one is the usual mistake. `$remote` is service-to-service: it is declared as a primitive on a class, it belongs to an app you also run, and it can carry a service account and proxy the remote's endpoints through your own server. `$client({ hostname })` is a consumer calling an app it does not host - a CLI, a worker, a script - and it declares nothing, registers nothing and serves nothing.

```typescript check
import { $env, z } from "alepha";
import { $remote } from "alepha/server/links";

class Gateway {
  env = $env(
    z.object({
      PAYMENTS_URL: z.text({ default: "http://localhost:4000" }),
    }),
  );

  payments = $remote({
    url: this.env.PAYMENTS_URL,
  });
}
```

> Auto-discovery of remote services is not currently supported. The `$remote` URL must be configured manually. Future versions may support service discovery via Redis.

### Service Account Authentication

For authenticated service-to-service communication, attach a service account:

```typescript
import { $serviceAccount } from "alepha/security";
import { $remote } from "alepha/server/links";

class Gateway {
  sa = $serviceAccount({
    oauth2: {
      url: "https://auth.internal/oauth2/token",
      clientId: "gateway",
      clientSecret: "your-client-secret",
    },
  });

  payments = $remote({
    url: "https://payments.internal",
    serviceAccount: this.sa,
  });
}
```

The service account is your server's own identity towards the remote. Its token is sent as a bearer:

- when the remote's registry is read at start, so the registry lists the `$secure` actions the account may call;
- with a call your server's code makes to the remote outside any incoming request (a job, a hook), when the call names no credential of its own.

It is never used while serving a request. There a call forwards the caller's `Authorization` header, so the remote authenticates the caller, and goes out without a credential when the caller sent none: a public action that relays to a `$secure` remote action answers 401 to an anonymous caller. A request without an `Authorization` header is not necessarily anonymous (an API key, a session cookie), and lending it the account would give any caller the account's rights. A credential on the `$client` scope or on the call wins in both cases.

### Proxying

Set `proxy: true` to expose the remote service's endpoints through the current server:

```typescript
payments = $remote({
  url: "https://payments.internal",
  proxy: true,
});
// Remote endpoints are now accessible via this server
```

This is useful when you have a backend-for-frontend (BFF) pattern and want to aggregate multiple services under a single API. A proxied request never carries the `serviceAccount`: it forwards the caller's request, so the remote authenticates the caller.

Without `proxy`, a remote is for your server's own code and nothing else: its actions are not listed by `/api/_links`, have no route, and cannot be called through `POST /api/_batch`. The same goes for `proxy: { disabled: true }`.

A plain `$proxy` sends neither `Cookie` nor `Authorization` upstream unless its `forward` option names them ([Credentials stay home](/docs/guides-server-static-and-proxy#credentials-stay-home)). A `$remote` proxy forwards `authorization` by itself, never the cookie; `proxy: { forward: [] }` sends neither, and `proxy: { forward: ["cookie", "authorization"] }` sends both. A [batched](#batching) call to a proxied action carries the same credentials as the proxy route (`authorization` and `cookie`, as `forward` says), and never the service account. The request's other headers, which the route does pass on, stay behind unless the call goes through the proxy itself, as below.

When the proxy declares `beforeRequest`, `afterResponse`, `rewrite`, `target` or `timeout`, or a [`$middleware`](/docs/guides-server-middlewares) covers its path (`/api/<name>`), a batched call goes through the proxy itself and runs them, once per entry, on the request a direct call would have been: its own method, URL, query and body, and the caller's headers, passed on as the route passes them (`request.raw` is a Web `Request` of the entry, on Node too). A `beforeRequest` or a middleware that throws refuses that entry with its status, and the others go on. Of what they leave on `request.reply`, the entry carries the body, or the error when the status is 400 or more, the batch's response carries the cookies, and the other headers are dropped.

`proxy` also accepts an object form - `proxy: { noInternal: true }` makes the remote reachable only through the proxy, not via internal `$client` calls - and `$remote` takes a `name` to label the link (defaults to the class member's name).

## Browser Usage

In React, use `useClient<T>()` to call server actions from the browser:

```typescript
import { useClient } from "alepha/react";

const ProductPage = () => {
  const api = useClient<ProductController>();

  const loadProduct = async (id: string) => {
    const product = await api.getProduct({ params: { id } });
    // product is fully typed
  };
};
```

In the browser, all calls go through HTTP. During SSR, local actions are called directly.

### Batching

Browser calls made within the same 10 ms window are coalesced into one `POST /api/_batch` request (at most 20 per batch, split beyond that). A lone call in its window goes out directly, identical calls (same action, params, query and body) share one result, and multipart uploads always bypass the batch. So does a call that sends something of its own (`headers` in its config, headers or another option in `options.request`, or a client whose scope names `headers` or an `authorization`): a batch entry holds an action name with its params, query and body, so such a call goes out as its own request. An abort signal alone (`{ request: { signal } }`) keeps the call in the batch: when it aborts, that call rejects with the signal's reason and the shared request goes on for the others. Each sub-action keeps its own status and error, sanitized like any other response (see [Error Handling](/docs/guides-server-error-handling)). Turn it off with the links options atom:

```typescript
import { linkOptionsAtom } from "alepha/server/links";

alepha.store.mut(linkOptionsAtom, (o) => ({ ...o, batch: false }));
```

The same atom carries `hostname`: the origin every host-less browser call goes to. Leave it unset on the web, where the page's own origin is the API; set it in a native shell (Capacitor), whose WebView origin is not. Calls to that origin are not batched.

## How Links Work

The `LinkProvider` maintains a registry of all available actions (local and remote). When a `$client` proxy is accessed:

1. It looks up the action by name in the link registry.
2. If the action has a local handler (same process), it calls the handler directly.
3. Otherwise it makes an HTTP request via `HttpClient`: an `$sse` link opens a stream, and a browser call to its own origin joins the [batch](#batching).
4. Authorization headers from the current request context are forwarded automatically. Outside any request, a call to a `$remote` carries its service account's token, when it has one.

```mermaid
flowchart TD
  C[Virtual action called] --> L{In the registry?}
  L -->|no| E[403 if pruned for this user, else 401]
  L -->|yes| H{Local handler?}
  H -->|yes| R[Handler runs in process]
  H -->|no| S{An $sse link?}
  S -->|yes| T[Event stream over HTTP]
  S -->|no| B{Browser with batching on?}
  B -->|yes| Q[Queued for POST /api/_batch]
  B -->|no| F[HttpClient request]
```

The proxy is built using JavaScript `Proxy`, so property access is intercepted at runtime and mapped to link lookups.
