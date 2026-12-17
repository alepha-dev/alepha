# Alepha - Server

## Installation

Part of the `alepha` package. Import from `alepha/server`.

```bash
npm install alepha
```

## Overview

Convention-driven HTTP server with automatic validation and type inference.

**Features:**

- Type-safe API endpoints with schema validation
- Lower-level HTTP route definitions
- Automatic request/response validation via Zod
- API actions under one configurable prefix (`/api` by default)
- Direct invocation (`run()`) or HTTP (`fetch()`)
- Built-in authentication integration
- Multipart file upload handling
- Response compression (gzip, brotli, zstd)
- Security headers (HSTS, CSP, X-Frame-Options, etc.)
- Content-type auto-negotiation (JSON, form-data, text)
- HTTP methods: GET, POST, PUT, DELETE, PATCH, HEAD, OPTIONS
- Error handling: BadRequestError, ValidationError, ForbiddenError, UnauthorizedError, ConflictError, NotFoundError

## API Reference

### Primitives

- [`$action`](/docs/reference-primitives-$action) - Creates a server action primitive for defining type-safe HTTP endpoints.
- [`$middleware`](/docs/reference-primitives-$middleware) - Applies middleware functions to the route at a path prefix and to every
- [`$route`](/docs/reference-primitives-$route) - Create a basic endpoint.
- [`$sse`](/docs/reference-primitives-$sse) - Creates a Server-Sent Events (SSE) primitive for streaming typed events to clients.

### Providers

- [`ServerEventLoopProbe`](/docs/reference-providers-servereventloopprobe) - The `loop.blocked` runtime rule: a handler that runs synchronous work (a
- [`ServerHealthProvider`](/docs/reference-providers-serverhealthprovider) - Registers `GET /health` and `GET /healthz`, and the two probes an
- [`ServerHelmetProvider`](/docs/reference-providers-serverhelmetprovider) - Provides a configurable way to apply essential HTTP security headers
- [`ServerMemoryProbe`](/docs/reference-providers-servermemoryprobe) - The `process.heap-growth` runtime rule: detects sustained memory leaks on
- [`ServerMultipartProvider`](/docs/reference-providers-servermultipartprovider) - Parses `multipart/form-data` request bodies into route handler input.
- [`ServerNotReadyProvider`](/docs/reference-providers-servernotreadyprovider) - On every request, this provider checks if the server is ready.
- [`ServerProvider`](/docs/reference-providers-serverprovider) - Base server provider to handle incoming requests and route them.
- [`ServerRequestMetricsProvider`](/docs/reference-providers-serverrequestmetricsprovider) - Reports how many database queries each request ran, and how long they took.
- [`ServerRouterProvider`](/docs/reference-providers-serverrouterprovider) - Main router for all routes server side.
- [`ServerRuntimeRules`](/docs/reference-providers-serverruntimerules) - The server's runtime rules (`alepha.server.rules.options`), judged on
- [`ServerSiteGateProvider`](/docs/reference-providers-serversitegateprovider) - The site gate: the whole site behind HTTP basic auth, turned on by the
- [`ServerSurfaceProvider`](/docs/reference-providers-serversurfaceprovider) - The HTTP surface of the classes a module declared and has not created
- [`ServerVersionProvider`](/docs/reference-providers-serverversionprovider) - Registers `GET /version`, answering "what is running here?".

### Environment Variables

Environment variables used to configure this module. These can be set in your `.env` file or through your deployment configuration.

| Variable             | Type    | Default   | Description                                                                                     |
| -------------------- | ------- | --------- | ----------------------------------------------------------------------------------------------- |
| `SERVER_HOST`        | text    | localhost | Set 0.0.0.0 to listen on all interfaces.                                                        |
| `SERVER_PORT`        | integer | 3000      | Set 0 to listen on a random port.                                                               |
| `SERVER_UNIX`        | text    | -         | Unix domain socket path to listen on instead of TCP host/port.                                  |
| `SERVER_UNIX_MODE`   | text    | -         | Octal file permission mode for the Unix domain socket (default 0600).                           |
| `SITE_GATE_PASSWORD` | text    | -         | Password of the site gate: with SITE_GATE_USERNAME, puts the whole site behind HTTP basic auth. |
| `SITE_GATE_USERNAME` | text    | -         | Username of the site gate: with SITE_GATE_PASSWORD, puts the whole site behind HTTP basic auth. |
| `TRUST_PROXY`        | boolean | true      | Trust proxy headers for client IP                                                               |
| `TRUST_PROXY_HOPS`   | integer | 1         | Number of trusted reverse proxies in front of this server                                       |
