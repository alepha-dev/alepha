# Dev Command

Start your development server with a single command. Hot reloading, fast refresh, environment variables - it all just works.

## Quick Start

```bash
alepha dev
```

That's it. Your app is running. Make changes and watch them appear instantly.

## Options

| Flag           | Description                                                                                                                                                 |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--only`       | Run only specific apps in a monorepo (comma-separated: `--only api,web`)                                                                                    |
| `--port`       | The port to serve on, ahead of `SERVER_PORT` and `dev.port`. `0` takes any free port. In a monorepo, the first app's port                                   |
| `--retry`      | Without a terminal, keep waiting for the edit that fixes a failed first boot instead of exiting with code 1. In workspace mode it is forwarded to every app |
| `--mode`, `-m` | Also load `.env.<mode>` and `.env.<mode>.local`. In workspace mode it is forwarded to every app                                                             |

## What It Does

The `dev` command runs your app through a Vite dev server (on [toolchain `bun`](/docs/cli-commands-toolchain#build-and-dev-on-toolchain-bun), through Bun's own, without hot reload):

```bash
alepha dev
# → http://localhost:5173 (the default when no port is configured)
```

### Port

The port is resolved in this order: the `--port` flag, then the `SERVER_PORT` environment variable, then `dev.port` in `alepha.config.ts`, then Vite's `server.port`, then `5173`. The chosen port is bound strictly - a second dev server on the same port fails loudly instead of drifting to `5174`:

```typescript
export default defineConfig({
  dev: { port: 3303 },
});
```

By default, the server listens on `localhost` only. Set `SERVER_HOST=0.0.0.0` to reach it from another device of your network.

### Without a terminal

A script, a CI job or a coding agent usually starts `alepha dev` in the background with its output going to a file. When there is no terminal, a first boot that fails (a syntax error, a missing module) exits with code 1 and one line, `alepha dev: failed reason="..."`, instead of waiting for a file save that nobody will make. Pass `--retry` to keep waiting anyway. In a terminal, `dev` still waits for the fix and reloads.

When a missing module is one of the app's own `workspace:` dependencies that is not linked into `node_modules`, the error says so and tells you to run the install again.

Once the server listens, it prints one plain line to wait for, instead of polling the port:

```bash
alepha dev --port 0 > dev.log 2>&1 &
grep -m1 "alepha dev: " <(tail -f dev.log)
# alepha dev: ready url=http://localhost:54012/ pid=4242
```

`--port 0` (or `SERVER_PORT=0`) takes any free port, so two servers started at once never collide, and the app reads the real port rather than `0`. The same facts are in `node_modules/.alepha/dev.json` (`status`, `url`, `port`, `pid`, and `reason` after a failure), which is deleted when the server stops. Colours are left out whenever the output is not a terminal; `FORCE_COLOR=1` brings them back.

The page's `console.error` and `console.warn` calls and its uncaught errors are printed in the dev server's output too, with source-mapped stacks, so a broken page shows up in the same log as the server. Vite does this by itself when it recognises a coding agent; without a terminal, `dev` turns it on for any caller.

You get:

- **Hot Module Replacement**: Changes appear instantly without full page reload
- **Fast Refresh**: React state preserved during edits
- **SSR in development**: Same rendering behavior as production
- **Source maps**: Debug your actual TypeScript code

Backend-only projects (no browser entry) run through the same Vite server - you still get instant reload on save, without a bundler/watcher setup of your own.

React Fast Refresh comes from Vite's React plugin, which `dev` registers for you. Set `dev.noViteReactPlugin: true` in `alepha.config.ts` to leave it out.

### Inspector

`alepha dev` mounts [`alepha/inspector`](/docs/guides-core-inspector) into the app on every load, so `alepha mcp` can see it. No app imports the inspector itself: a production build carries it only when built with `alepha build --inspect`.

### Workspace Mode

Run `alepha dev` from a workspace root with an `apps/` directory, and it spawns every app in parallel:

```bash
alepha dev
# → api   http://localhost:5173
# → web   http://localhost:5174
```

- Each app gets a port from its position in the `apps/` listing, starting at 5173, or at `--port` when given (`--port 0` gives every app a free port of its own). Ports are stable: `--only web` keeps `web` on the same port it has when all apps run, so OAuth redirect URIs and client configs stay valid.
- Each app runs with `SERVER_PORT` set to that port and `APP_NAME` set to its name in upper case, which prefixes its log lines.
- `--only api,web` filters which apps start, and `--mode` and `--retry` are forwarded to every app.
- Scoped directories (`apps/@myorg/api`) are supported.

## Entry Point Detection

Alepha looks for your server entry under `src/`, in this order:

1. `src/main.server.ts` (or `.tsx`)
2. `src/main.ts` (or `.tsx`)

The browser entry is optional and resolved the same way: `src/main.browser.ts(x)`, then `src/main.ts(x)`. A stylesheet is picked up from `src/main.css`, `src/styles.css`, or `src/style.css`.

You can override any of these in `alepha.config.ts`:

```typescript check filename=alepha.config.ts
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  entry: {
    server: "src/server.ts",
    browser: "src/client.ts",
    style: "src/theme.css",
  },
});
```

> **Entry Point Required**
>
> If no server entry is found, the command fails with the list of paths it tried.

## Environment Variables

> **Automatic .env Loading**
>
> The `dev` command automatically loads `.env` files - no extra setup required.
>
> On a fresh clone there is no `.env`, since it is gitignored. When the project has a `.env.example`, `dev` first copies it to `.env` (readable by its owner only) and says so. It never overwrites an existing `.env`, and leaves `.env.local` and `.env.<mode>` alone.

### The generated APP_SECRET

The first `dev` of a checkout also generates an `APP_SECRET`, the key that signs sessions, writes it to `node_modules/.alepha/.env` (readable by its owner only) and says so. You have nothing to set to sign in during development, and the secret is never the framework's public default.

That file is loaded last: an `APP_SECRET` from the shell or from the project's `.env` files wins, and an empty one (`APP_SECRET=`) counts as unset.

Deleting the file gives the next `dev` a new secret, which ends every session signed with the old one. It lives in `node_modules`, so deleting that folder to reinstall signs you out of the app in development. The default SQLite database is in the same folder and goes with it: to keep both, set `APP_SECRET` and `DATABASE_URL` in `.env`.

### Your own variables

Environment variables from `.env` are available immediately:

```bash filename=.env
DATABASE_URL=postgres://localhost/mydb
API_KEY=secret123
```

These are available in your code via `process.env` or the `$env` primitive:

```typescript check
import { $env, z } from "alepha";

class MyService {
  protected readonly env = $env(
    z.object({
      DATABASE_URL: z.text(),
      API_KEY: z.text(),
    }),
  );

  connect() {
    console.log(this.env.DATABASE_URL);
  }
}
```

## Vite Integration

Under the hood, the dev server is Vite, fully configured by the Alepha CLI:

- **React Fast Refresh**: Edit components without losing state
- **Server-Side Rendering**: Your pages render on the server during development
- **API Routes**: Define `$action` endpoints that work seamlessly
- **Static Assets**: Import images, fonts, and other assets directly

You need no `vite.config.ts`: Alepha wires React, Tailwind (when `tailwindcss` is installed), tsconfig path aliases and the SSR pipeline automatically. To add extra Vite plugins, declare `vite.plugins` in `alepha.config.ts` (a project that keeps its own `vite.config.ts` still merges in too):

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  vite: {
    plugins: [],
  },
});
```

## Debugging

### Server-Side Code

Your server code runs in Node.js. Use standard debugging - `--inspect` on the CLI process, or VS Code's debugger with a `launch.json` config.

### Client-Side Code

Open browser DevTools. Your TypeScript source maps are there.

### Logs

Alepha's logger writes to the console during development. Control verbosity with environment variables:

```bash
LOG_LEVEL=debug alepha dev   # More details
LOG_LEVEL=trace alepha dev   # Everything
```

## Auto-Configuration

The first time you run `dev`, Alepha creates a `tsconfig.json` if it's missing. This means you can literally start with just a `src/main.ts` file:

```typescript check
// src/main.ts
import { Alepha } from "alepha";

const alepha = Alepha.create();
await alepha.start();
```

> **Zero Config Start**
>
> You don't need to run `alepha init` first - just start coding. `init` gives you the full scaffold; `dev` only needs an entry file.

## Tips

**Keep the terminal visible.** Errors and logs appear there. It's your feedback loop.

**Trust your IDE.** Let your editor show type errors as you code. When you're done, run `alepha verify` to catch everything at once.

**Trust the hot reload.** If something looks wrong, try a hard refresh (`Cmd+Shift+R`). If that doesn't help, restart the dev server.

**Check network tab.** For API debugging, the browser's network tab shows all requests to your `$action` endpoints.
