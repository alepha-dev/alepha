# Error Handling

Every error in Alepha is declared with `$error`: a name, and a schema for the data it carries. HTTP errors are one family of them, rooted at `HttpError`, whose data carries the HTTP `status`. The router answers any `HttpError` with that status; anything else becomes `500 Internal Server Error`.

To make the errors an action may answer with part of its contract (typed `data`, OpenAPI, `instanceof` in the browser, and a `500` for anything else), declare them on the action: see [Typed errors](/docs/guides-server-typed-errors).

## HttpError

Throw an `HttpError` for a one-off status. The data comes first, the message (and a cause) last, as for `Error`:

```typescript check
import { HttpError } from "alepha/server";

throw new HttpError({ status: 502 }, { message: "Upstream failed" });
```

`error.status` reads `error.data.status`.

## Built-in Errors

Alepha declares the common statuses, each an `HttpError.extend(...)`:

```typescript check
import {
  BadRequestError,
  UnauthorizedError,
  ForbiddenError,
  NotFoundError,
  ConflictError,
  ValidationError,
} from "alepha/server";

throw new NotFoundError("User not found");
throw new BadRequestError("Invalid input");
throw new UnauthorizedError("Not authenticated");
throw new ForbiddenError("Access denied");
throw new ConflictError("Entity already exists");
throw new ValidationError("Validation has failed");
```

Each has a name, a status and a default message:

| Constant                  | Name                    | Status | Default message                         |
| ------------------------- | ----------------------- | ------ | --------------------------------------- |
| `BadRequestError`         | `BAD_REQUEST`           | 400    | "Invalid request body"                  |
| `ValidationError`         | `VALIDATION_FAILED`     | 400    | "Validation has failed"                 |
| `UnauthorizedError`       | `UNAUTHORIZED`          | 401    | "Not allowed to access this resource"   |
| `ForbiddenError`          | `FORBIDDEN`             | 403    | "No permission to access this resource" |
| `NotFoundError`           | `NOT_FOUND`             | 404    | "Resource not found"                    |
| `ConflictError`           | `CONFLICT`              | 409    | "Entity already exists"                 |
| `PayloadTooLargeError`    | `PAYLOAD_TOO_LARGE`     | 413    | "Payload too large"                     |
| `TooManyRequestsError`    | `TOO_MANY_REQUESTS`     | 429    | "Too Many Requests"                     |
| `InternalServerError`     | `INTERNAL_SERVER_ERROR` | 500    | "Internal Server Error"                 |
| `ServiceUnavailableError` | `SERVICE_UNAVAILABLE`   | 503    | "Service Unavailable"                   |

The server raises one more on its own: `ServerNotReadyError` (`SERVER_NOT_READY`, a `ServiceUnavailableError`), the 503 with `Retry-After: 5` it answers to every request but `/livez` before the app is ready, and to `/readyz` while it stops. It is an expected answer, not a fault, so the server logs it at `warn` without a stack (at `debug` on a `silent` route such as `/health`), never at `error`. An error reporter hooked on `server:request:error` can skip it with `error instanceof ServerNotReadyError`, while `!alepha.isReady() || alepha.isStopping()`: an upstream server's not-ready 503, rebuilt by `HttpClient` and re-thrown by a ready server, is the same class and a real failure. A 503 your own code throws stays an error.

## Your Own Errors

Derive an error from any of them with `.extend`, adding a schema for the data the client needs:

```typescript check
import { z } from "alepha";
import { HttpError, NotFoundError } from "alepha/server";

export const SlugTaken = HttpError.extend({
  name: "SLUG_TAKEN",
  default: { status: 409 },
  schema: z.object({ slug: z.text() }),
  message: (data) => `Slug '${data.slug}' is already taken`,
});

export const ProjectNotFound = NotFoundError.extend({
  name: "PROJECT_NOT_FOUND",
});

throw new SlugTaken({ slug: "home" });
```

There are no error classes to write: [`alepha check`](/docs/guides-testing-conventions) refuses one. See [Typed errors](/docs/guides-server-typed-errors) for the full `$error` API.

## Error Identification

`instanceof` works on every declared error, its parents included (`ProjectNotFound` is a `NotFoundError` and an `HttpError`). For an error that crossed some boundary without being rebuilt, `isHttpError` checks the shape:

```typescript
import { isHttpError } from "alepha/server";

if (isHttpError(error)) {
  // anything with a numeric status
}

if (isHttpError(error, 404)) {
  // specifically a 404
}
```

## Error Chaining

Pass a `cause` to keep the original error:

```typescript
import { HttpError } from "alepha/server";

try {
  await externalService.call();
} catch (error) {
  throw new HttpError(
    { status: 502 },
    { message: "Upstream service failed", cause: error },
  );
}
```

The cause's name and message go to the response under `cause`:

```json
{
  "name": "BAD_GATEWAY",
  "message": "Upstream service failed",
  "data": { "status": 502, "requestId": "abc-123" },
  "cause": { "name": "FetchError", "message": "Connection refused" }
}
```

## Error Response Format

Every error is serialized the same way, `{ name, message, data, cause? }`:

```json
{
  "name": "NOT_FOUND",
  "message": "User not found",
  "data": { "status": 404, "requestId": "abc-123" }
}
```

- `name` is the error's name. A one-off `new HttpError({ status })` is named after its status (`PAYLOAD_TOO_LARGE`).
- `data` is the error's data: `status`, the `requestId`, an optional `details` (longer prose), plus whatever its own schema declares.

`HttpClient` rebuilds the declared class from that body, so `instanceof SlugTaken` holds in the browser.

## Production Sanitization

In production (`NODE_ENV=production`), **5xx responses are stripped before they reach the client**: `message` becomes `"Internal Server Error"`, and `cause` and `data.details` are dropped. A 5xx message is internal - it routinely carries DB connection strings, upstream hostnames, and credentials - so it belongs in your logs, not in the response. The `requestId` is always preserved, which is how you correlate the sanitized response with the full error in your logs.

**4xx responses are never sanitized.** A `BadRequestError("age must be a positive integer")` is deliberate, client-facing context and is passed through verbatim, `cause` included.

Outside production nothing is stripped, so local debugging shows the real error.

This rule applies to every path an error can take to a client, including batched actions (`POST /api/_batch`) - a sub-action that fails with a 5xx reports `"Internal Server Error"` in its `error` field, while a 4xx sub-action keeps its message:

```json
[
  { "action": "getUser", "status": 200, "data": { "id": "1" } },
  {
    "action": "chargeCard",
    "status": 500,
    "error": "Internal Server Error",
    "name": "INTERNAL_SERVER_ERROR",
    "requestId": "abc-123"
  },
  {
    "action": "updateSlug",
    "status": 409,
    "error": "Slug 'home' is already taken",
    "name": "SLUG_TAKEN",
    "requestId": "abc-123",
    "errorData": { "slug": "home" }
  }
]
```

A failed entry carries what the action's own response would, its `cause` excepted: `name` is the error's name, `requestId` is the batch request's, and `errorData` is the error's data without `status` and `requestId`, absent when nothing is left. The client rebuilds the declared class from them, so `instanceof SlugTaken` holds for a batched call too.

Use the `server:request:error` hook below to ship the unsanitized error to your logger or Sentry.

## Which Action Failed

On the client, the error a failed `$client` call throws names the action it called, in `error.action`: its `name`, its `method` and its `path`, the route pattern a direct call requests (`/api/users/:id`, never the URL with its ids). It is set for a call sent on its own and for one sent in a batch, and absent on the server that raised the error. A call that gets no response (the network is down, the host unreachable) carries it too, on the browser's own `TypeError`.

```ts
try {
  await api.listUsers();
} catch (error) {
  if (isHttpError(error)) {
    // { name: "listUsers", method: "GET", path: "/api/users" }
    console.log(error.action, error.data.requestId);
  }
}
```

Together with `data.requestId`, which the server also logs, it ties a failure the browser saw to the server error that caused it.

## Errors from Elsewhere

An error that is not an `HttpError` but carries a numeric `status` (common in upstream libraries) is answered with that status, named after it (`502` is `BAD_GATEWAY`), under the same 5xx sanitization. That holds for the statuses Alepha has a name for: 400, 401, 403, 404, 405, 409, 410, 413, 415, 422, 429, 500, 501, 502, 503 and 504. Anything else becomes a `500 INTERNAL_SERVER_ERROR`.

A `TimeoutError` from `alepha` (an action's `timeout`, an outbound call's deadline) is not an `HttpError`, but answers like one: `503`, named `TIMEOUT`.

> Outside production, a handler that throws a bare `Error` triggers an explicit dev warning telling you it will surface as `"Internal Server Error"` once deployed - the sanitization above is invisible locally, so the warning is the only signal you get before production.

The router decides a response in this order:

```mermaid
flowchart TD
  E[Handler throws] --> A{Client gone?}
  A -->|yes| X[499, logged at debug, no hook]
  A -->|no| H[server:request:error hook]
  H --> S{Hook set reply.status?}
  S -->|yes| D[The hook's response]
  S -->|no| T{HttpError or TimeoutError?}
  T -->|yes| J[Its status and JSON body]
  T -->|no| N{Named numeric status?}
  N -->|yes| K[That status, named after it]
  N -->|no| F[500 INTERNAL_SERVER_ERROR]
```

## Global Error Handling

Use the `server:request:error` hook to intercept errors across all routes:

```typescript check
import { $hook } from "alepha";
import { $logger } from "alepha/logger";

class ErrorHandler {
  log = $logger();

  onError = $hook({
    on: "server:request:error",
    handler: async ({ error, request }) => {
      this.log.error("Request failed", {
        error,
        path: request.url.pathname,
        method: request.method,
      });
    },
  });
}
```

The `server:request:error` hook receives `{ error, request, route }` and fires after the error is caught but before the response is sent. The reply's body and status are reset at this point. A hook that sets `request.reply.status` (a custom error page, for instance) owns the response, and the default JSON error is not written.

A failing sub-action of `POST /api/_batch` fires the hook too, with a stub `route` holding only the failing action's `path`; there a status the hook sets is ignored, since the batch has already answered 200 for its other entries. A request whose client disconnected fires nothing.

## Schema Validation Errors

When a request fails schema validation (invalid params, query, headers or body), Alepha throws a `ValidationError` (`VALIDATION_FAILED`, status 400) automatically. You do not need to validate request data manually.

```json
{
  "name": "VALIDATION_FAILED",
  "message": "Invalid request body: 'email' is required (/email)",
  "data": {
    "status": 400,
    "requestId": "abc-123",
    "part": "body",
    "issues": [
      { "path": "/email", "message": "'email' is required" },
      { "path": "/address/city", "message": "'address/city' is required" }
    ],
    "details": "/email"
  },
  "cause": {
    "name": "SCHEMA_VALIDATION",
    "message": "Invalid input: 'email' is required at /email"
  }
}
```

- `part` is the part of the request that was refused: `params`, `query`, `headers` or `body`.
- `issues` lists the fields that failed in it, as `{ path, message }`: all of them (at most 50), except that in `query` and `headers` a value of the wrong type is reported alone. It is absent when a text body is not a string. `path` is a JSON pointer into that part, and `""` is the part as a whole.
- `details` is the path of the first issue, absent when that path is empty.

A handler refuses a field the schema cannot judge by throwing the same error, and the client reads `part` and `issues` the same way:

```typescript check
import { ValidationError } from "alepha/server";

throw new ValidationError({
  part: "body",
  issues: [{ path: "/email", message: "Email already in use" }],
});
```

A form built with `useActionForm` shows each issue under its field: see [Forms](/docs/guides-frontend-forms).
