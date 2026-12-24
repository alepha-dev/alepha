# OpenAPI Documentation

Alepha auto-generates OpenAPI 3.0 specifications from your `$action` definitions using the `$swagger` primitive.

## Setup

```typescript check
import { $swagger } from "alepha/server/swagger";

class App {
  docs = $swagger({
    info: {
      title: "My API",
      version: "1.0.0",
      description: "Product catalog REST API",
    },
  });
}
```

This serves the OpenAPI JSON at `/docs/json`. `$swagger` serves no viewer. For one, add `$uiSwagger` from `@alepha/ui/swagger`, an explorer page at `/docs` that knows the app's session and permissions (see the `@alepha/ui` package page), or point any OpenAPI viewer at `/docs/json`:

```typescript
import { $uiSwagger } from "@alepha/ui/swagger";
import { $swagger } from "alepha/server/swagger";

class App {
  openapi = $swagger({ info: { title: "My API", version: "1.0.0" } });
  docs = $uiSwagger();
}
```

## Configuration

The `$swagger` primitive accepts these options:

| Option        | Default                                            | Description                                       |
| ------------- | -------------------------------------------------- | ------------------------------------------------- |
| `info`        | `{ title: "API Documentation", version: "1.0.0" }` | OpenAPI info block                                |
| `prefix`      | `"/docs"`                                          | Base path for documentation endpoints             |
| `disabled`    | `false`                                            | Disable documentation entirely                    |
| `excludeTags` | `[]`                                               | Tag names to hide from documentation              |
| `rewrite`     | -                                                  | Function to modify the generated OpenAPI document |
| `servers`     | server hostname                                    | OpenAPI `servers` array                           |

Only the first `$swagger` in the app is read. The document is built in memory and served from a route, so it works the same on every runtime, serverless included.

### Moving off `$swagger({ ui })`

The Swagger UI that `alepha` vendored is gone, and with it the `ui` option, its `SwaggerUiOptions` (`root`, `persistAuthorization`, `initOAuth`) and the `alepha.build.assets` step that copied its files into `dist/`. An app that passed `ui` no longer type-checks:

1. Drop `ui` from the `$swagger(...)` call. The document stays at `<prefix>/json`.
2. For a viewer, add `docs = $uiSwagger()` (with `spec: "<prefix>/json"` when the prefix is not `/docs`). It calls with the signed-in session, so there is no `initOAuth` or persisted token to configure; a token can still be typed in its Credentials panel.
3. Or keep any OpenAPI viewer of your choice, pointed at the JSON route.

### Custom Prefix

```typescript
docs = $swagger({
  prefix: "/api-docs",
  info: { title: "My API", version: "2.0.0" },
});
// JSON at /api-docs/json
```

### Excluding Tags

Tags correspond to action groups (class names by default). Hide internal endpoints:

```typescript
docs = $swagger({
  info: { title: "Public API", version: "1.0.0" },
  excludeTags: ["InternalController", "admin"],
});
```

### Rewriting the Document

Modify the generated OpenAPI document before it is served:

```typescript
docs = $swagger({
  info: { title: "My API", version: "1.0.0" },
  rewrite: (doc) => {
    doc.components ??= {};
    doc.components.securitySchemes = {
      apiKey: {
        type: "apiKey",
        in: "header",
        name: "X-API-Key",
      },
    };
  },
});
```

## How Actions Map to OpenAPI

Each `$action` with a `schema` becomes an OpenAPI operation; an action without one is left out of the document:

- **Operation ID**: The action name (property key or explicit `name`).
- **Tag**: The action group (class name or explicit `group`). Colons render as separators: group `admin:files` becomes tag `admin / files`, and `excludeTags` matches either spelling.
- **Summary/Description**: From the `summary` and `description` options on `$action`. Importing `alepha/server/swagger` adds `summary`, `hide` and `deprecated` to the `$action` options: `hide: true` drops the operation from the document, `deprecated: true` flags it.
- **Parameters**: Generated from `schema.params` (path) and `schema.query` (query). A query parameter is `required` unless it is optional or has a default, and a schema's `example` (or first `examples` entry) is carried over.
- **Request Body**: Generated from `schema.body`. Objects become `application/json`; a body with a `z.file()` or `z.stream()` field becomes `multipart/form-data`, the file as a `binary` string.
- **Response**: Generated from `schema.response`. Objects, arrays, records and tuples are `application/json`, strings, enums, literals and scalars `text/plain` (as the router serves them), a `z.file()` or a `z.stream()` `application/octet-stream`. A union has the content types of its members, an `.optional()` or `.nullable()` response, a file included, adds a `204 No Content`, and a response that cannot be described (`z.any()`) is `application/json` with an empty schema. A `400 Bad Request` is added when the action validates a body, query or params, and an action with no `response` schema is documented as `204 No Content`.

A schema carrying a `title` in its metadata (`z.object({...}).meta({ title: "Product" })`) is hoisted into `components/schemas` and referenced with `$ref`, so a shared schema appears once in the document.

Schema descriptions propagate to OpenAPI field descriptions:

```typescript
schema: {
  body: z.object({
    email: z.email().describe("User's email address"),
    age: z.integer().describe("User's age in years"),
  }),
}
```

## Alepha Extensions

Each operation also carries what Alepha knows about it, under `x-alepha-*` keys. Standard OpenAPI viewers ignore them; an explorer that knows Alepha reads them. A key with nothing to say is left out.

| Key                    | Value                                                                                                                                                   |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `x-alepha-action`      | `{ name, group }`: the `$action` as `useClient` names it, and its raw group (`admin:files`)                                                             |
| `x-alepha-middlewares` | The names of the middlewares the action runs through, in order (`["$secure", "$rateLimit"]`)                                                            |
| `x-alepha-security`    | `{ roles?, permissions? }` when a middleware gates the action: any one role admits, every permission is required. `{}` means a signed-in user is enough |
| `x-alepha-errors`      | The names of the declared `errors` of a strict action (`["NOT_FOUND"]`)                                                                                 |
| `x-alepha-timeout`     | The deadline in milliseconds, the action's own or the global one                                                                                        |

`x-alepha-security` is read from the middlewares' `meta`, not from their names: `$secure` sets `MIDDLEWARE_ROLES` and `MIDDLEWARE_PERMISSIONS` (comma-separated, exported from `alepha`) alongside `MIDDLEWARE_PROTECTED`, and a gate of your own documents itself by setting the same keys.

## Webhooks

An app that declares `$webhook` events gets an `x-webhooks` section in the
document, one entry per event: a `POST` whose JSON body is the webhook
envelope with the event's own `data` schema, the `webhook-id`,
`webhook-timestamp` and `webhook-signature` headers, and a `2XX` response. It
is an extension key, read by documentation tools for 3.0 documents, because
the document stays OpenAPI 3.0 and the top-level `webhooks` field is a 3.1
one. It is added before `rewrite` runs, so you can edit it there, and it is
absent when the app declares no webhook. See the
[webhooks guide](/docs/guides-features-webhooks).

## Security in OpenAPI

Actions that carry the `$secure` middleware (`use: [$secure(...)]`) are documented with a Bearer JWT security requirement; the `bearerAuth` scheme is emitted whenever at least one such action exists. Actions without `$secure` carry no security requirement.

The test is not the middleware's name but its `MIDDLEWARE_PROTECTED` flag, so a middleware of your own that sets it is documented the same way. Every secured action also gets a `401 Unauthorized` response. Only the action's own `use` counts: a `$secure()` applied through a path-scoped `$middleware` gates the route and documents nothing.

## Documented Errors

An action that declares [`errors`](/docs/guides-server-typed-errors) documents the responses it can actually give:

- the statuses its middlewares declare in their `MIDDLEWARE_RESPONSES` meta (`$secure()` 401, plus 403 with roles or permissions; `$rateLimit` 429);
- each declared error under its status, with its code and `data` schema, as a `oneOf` when two share a status;
- the `500` any undeclared error becomes.

An action with a timeout, its own or the global one, documents the `503` of its `TimeoutError`, with or without `errors`. Without `errors`, no other error response is documented beyond the `400` and the `401` of a secured action.

Keys you never want in the document can be stripped everywhere with the `swaggerOptions` atom: `alepha.store.mut(swaggerOptions, (o) => ({ ...o, excludeKeys: ["internalNote"] }))`.
