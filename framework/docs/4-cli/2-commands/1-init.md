# Init Command

Create an Alepha project. The `init` command sets up everything you need - configuration files, dependencies, and project structure - so you can focus on building, not configuring.

## Quick Start

```bash
alepha init my-app
cd my-app
alepha dev
```

That's it. You now have a working full-stack Alepha project.

## One Shape, Two Presets

Every Alepha project gets the same structure: an API module, a React web module with SSR, and Tailwind CSS. That part is not configurable, and deliberately so. A single canonical layout means anyone opening an Alepha project - a teammate, a contributor, or an AI assistant - already knows where everything lives. Scaffolding that lets you move the furniture buys a little convenience up front and costs you a code base that looks different in every repository.

A preset does not move the furniture. It decides what is mounted on top of it:

| Preset    | What you get                                                                                             |
| --------- | -------------------------------------------------------------------------------------------------------- |
| `default` | The skeleton. API module, web module, Tailwind.                                                          |
| `saas`    | The skeleton **plus** the identity surface: `@alepha/ui`, sign-in, an account area and an admin console. |

```bash
alepha init my-app --preset=saas
```

Both produce the same `src/api/`, `src/web/`, `src/main.server.ts` and `src/main.css`. Nothing is renamed or relocated between them, so the "which flags did I pass six months ago?" question has no purchase - you can see the answer by looking at `src/web/index.ts`.

This is the one axis worth branching on because it is the one you cannot easily add later by deleting something. Going the other way is trivial: if you don't need the web module, delete `src/web/`.

## What It Does

1. **Creates configuration files**: `tsconfig.json`, `alepha.config.ts`
2. **Sets up package.json**: Adds Alepha dependencies and standard scripts
3. **Configures your package manager**: Works with Yarn, pnpm, npm, or Bun
4. **Installs dependencies**: Gets everything ready to run
5. **Scaffolds the project**: `src/api/`, `src/web/`, both entry points, and a starter test
6. **Initializes git**: Writes a `.gitignore` when there is none, then runs `git init` if you're not already in a repo
7. **Writes agent docs**: `AGENTS.md`, which coding agents read on their own, so they understand the project. It carries the conventions `alepha check` enforces, generated from the installed version's rule list. It also registers `alepha mcp` in `.mcp.json`, merged into an existing file rather than replacing it

## Options

| Flag                    | Description                                                                                                                               |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `--infra <provider>`    | Optional production infra: `cloudflare` (or `cf`), or `lore` to deploy through Lore                                                       |
| `--lore-project <slug>` | With `--infra lore`: the Lore project slug. Defaults to the `name` in `package.json`                                                      |
| `--lore-url <url>`      | With `--infra lore`: the Lore instance. Else `LORE_URL`, else `https://lore.alepha.app`                                                   |
| `--preset <name>`       | Project shape: `default` (the default) or `saas`                                                                                          |
| `--pm <manager>`        | Package manager to use: `yarn`, `npm`, `pnpm`, or `bun`                                                                                   |
| `--toolchain <name>`    | The [toolchain](/docs/cli-commands-toolchain#two-toolchains) that lints, type checks and tests the project: `node` (the default) or `bun` |
| `--force`, `-f`         | Override existing files                                                                                                                   |

The first positional argument is the target path:

```bash
alepha init my-app
```

This creates `./my-app/` and scaffolds into it. An absolute path is taken as
given, so `alepha init /tmp/my-app` scaffolds there rather than under the
current directory.

With no argument, `init` picks its target from what the current directory holds:

| Current directory            | Result                                                                                   |
| ---------------------------- | ---------------------------------------------------------------------------------------- |
| Empty                        | Scaffolds **in place** - `mkdir my-app && cd my-app && alepha init` does what you expect |
| Has a `package.json`         | Fills in whatever is missing, in place                                                   |
| Non-empty, no `package.json` | Creates `./my-app/`, so a stray `init` can't scatter files over unrelated work           |

Dotfiles don't count towards "empty", so running `git init` first is fine.

`--toolchain` and `--pm` are separate choices: `--pm bun` installs packages with Bun and changes nothing else.

```bash
alepha init my-app --toolchain bun
```

A package of an existing workspace follows the toolchain of the root, so `--toolchain` is refused there.

## Generated Structure

```txt
my-app/
├── src/
│   ├── api/
│   │   ├── controllers/HelloController.ts
│   │   ├── schemas/helloResponseSchema.ts
│   │   └── index.ts                 # ApiModule
│   ├── web/
│   │   ├── components/Home.tsx
│   │   ├── AppRouter.ts
│   │   └── index.ts                 # WebModule
│   ├── main.server.ts               # Server entry
│   ├── main.browser.ts              # Browser entry
│   └── main.css                     # @import "tailwindcss"
├── test/dummy.spec.ts
├── public/favicon.svg
├── .env.example                     # committed template for .env
├── alepha.config.ts
├── tsconfig.json
├── .mcp.json                        # registers `alepha mcp`
└── AGENTS.md
```

The router is wired to the API out of the box - `AppRouter.ts` calls `HelloController` through `$client`, giving you an end-to-end type-safe request on the first run.

**Dependencies:** `alepha`, `react`, `react-dom` and, as dev dependencies, `@types/react` and `tailwindcss`.

The toolchain - TypeScript, Vite, a linter, a formatter, a test runner, drizzle-kit - comes with `alepha` and never appears in your `package.json`. Upgrading `alepha` moves the whole toolchain at once. The build tools are installed [once per machine](/docs/cli-commands-toolchain#where-the-tools-live), not in every project.

## The `saas` Preset

```bash
alepha init my-app --preset=saas
```

Everything above, plus a working identity surface on first run:

| Surface            | What's there                                                                         |
| ------------------ | ------------------------------------------------------------------------------------ |
| `/auth/*`          | Login, register, password reset, email verification                                  |
| the account dialog | Profile, security, sessions, API keys, connected apps, over the page                 |
| `/admin/*`         | Users, sessions, keys, audit log - and any other console page whose module you mount |

It adds one dependency, `@alepha/ui`, and changes these source files:

```txt
src/
├── api/
│   ├── Realm.ts                     # ← new: $realm + the admin:ui permission
│   └── index.ts                     # + AlephaOrm, AlephaApiUsers
├── web/index.ts                     # + AuthRouter, AccountDialog, AdminRouter
├── web/AppRouter.ts                 # + the layout page wrapping home
├── web/components/Layout.tsx        # ← new: DialogProvider, Toaster, ButtonUser
└── main.css                         # @import "@alepha/ui/styles.css"
```

Note what is _not_ there: no chrome file, and no changes to `main.server.ts` or `main.browser.ts`. The router options atoms default to `{}`, and their `homeRouteName` / `loginRouteName` defaults already point at the pages this scaffold mounts. Configure them when you want your own branding, not before.

### Your first admin

`src/api/Realm.ts` reads the admin list from the `ADMIN_EMAIL` environment variable via `$env` - and `init` already wrote a gitignored `.env` with the address from `git config user.email`, so a fresh project has a working admin without editing anything. Register with that address and you are promoted to admin, which is what gets you into `/admin`.

Per deployed environment, set `ADMIN_EMAIL` where that environment's variables live (`.env.production`, your platform's dashboard). The address lives in an environment variable rather than the scaffolded source because a committed placeholder address is a real address someone else could register, and the promotion is automatic.

### What's on, and what isn't

`Realm.ts` turns on one feature, `apiKeys`, which the database alone can back. Audits and the session purge are not features: they always run. The other features (`notifications`, `avatars`, `parameters`, `oauth`) need a mailer, a bucket or their own configuration, so they stay off until you have wired the provider. `testAccounts` needs none of these and is off too: turn it on where tests sign in, see [Test accounts](/docs/guides-security-test-accounts).

That is also why `verifyEmailRequired` and `resetPasswordAllowed` are `false`: both can only complete by sending a code, and a realm that asks for either while `notifications` is off is refused at boot. Turn on `notifications`, configure a mail provider, then turn them on.

Admin and account pages follow the same rule automatically. Each one resolves its action against `/api/_links` and hides when it is absent, so turning on a feature makes its screens appear and removing a module takes its screens away - you never get a nav entry pointing at a 404.

### Database

The preset mounts `AlephaOrm`, so the app needs a database. In development, an unset `DATABASE_URL` means a local sqlite file under `node_modules/.alepha/`. Production refuses to start without the variable: `.env.example` documents it, commented out, with a Postgres URL as the example.

In development `DATABASE_SYNC` defaults to `true`: your entities are pushed to the database on boot, and there is nothing to generate before the first `alepha dev`.

`init` also freezes the schema it just mounted: it runs `alepha db migrations create --name=initial_schema`, so the project passes `alepha verify` (which always runs `db migrations check`) on commit zero, and a production boot finds migrations to apply. If that step fails, `init` warns and continues; run it yourself before your first `verify` or deploy. After changing an entity, generate the next one:

```bash
alepha db migrations create
```

### Not available for Expo

Expo brings its own client runtime, so `init` skips the web module for it - and all three routers are React pages. `--preset=saas` in an Expo project fails rather than quietly scaffolding an API with no UI.

## Cloudflare Infra

```bash
alepha init my-app --infra cloudflare
cd my-app
alepha deploy
```

`--infra cf` is equivalent. Both `default` and `saas` presets support it. The flag writes an active `infra({ environments: { production: cloudflare() } })` plugin and the canonical imports from `alepha/cli/config` and `alepha/cli/infra`. It does not force a general build runtime. With no flag, the optional plugin stays commented out. Init never authenticates or calls Cloudflare.

`npm create alepha my-app -- --yes --infra cloudflare` forwards the same typed choice without a provider question (`--infra lore` and its flags are forwarded the same way). Other providers and the old `--platform` and `--deploy` flags are rejected. `create-alepha` does not forward a force flag.

`--infra` only writes a fresh `alepha.config.ts`. When the file already exists, `alepha init --infra cloudflare` refuses before scaffolding anything or installing, and prints the canonical configuration to add by hand: an in-place edit would need a parser for your imports and plugin list, and the TypeScript compiler as a dependency, for a change made once. Naming an existing nonempty target still requires `--force`, and so does replacing the config: force is the broad scaffold replacement mode, `alepha.config.ts` included, while an existing `.env` is preserved.

See [Infra](/docs/cli-plugins-infra) for auth, full versus granular deployment, and arbitrary environment names.

## Lore Infra

```bash
alepha init my-app --infra lore
```

`--infra lore` writes an active `infra({ environments: { production: lore() } })` plugin, importing `lore` from `@alepha/lore/cli`, and adds `@alepha/lore` to `package.json`. It also mounts `AlephaSigil` from `@alepha/lore/sigil` in both entry points, for telemetry. The Lore project is the `name` in `package.json`, on `https://lore.alepha.app`, and the `verify` script is the check Lore runs before a change lands.

When one of these is not what you want, say so and `init` writes it to `lore.json`:

```bash
alepha init my-app --infra lore --lore-project acme --lore-url https://lore.example.com
```

```json
{ "project": "https://lore.example.com/acme" }
```

`--lore-url` defaults to `LORE_URL`, else `https://lore.alepha.app`. `init` then runs the project's own `lore project link <project>`, which checks the project exists, and prints the steps to run when it cannot (no login yet, or no such project). The same rule as Cloudflare holds for an existing `alepha.config.ts`: it is refused without `--force`, with the configuration to add by hand.

## Empty Directory Check

When you name a target path, the directory must be empty (a lone `package.json` is allowed, since that's normal for a workspace package). Use `--force` to scaffold over existing files.

A bare `alepha init` fills missing files without replacing them. With `--infra` or `--toolchain`, an existing `alepha.config.ts` is refused: the message says what to add to it.

## Package Manager Detection

If you don't specify `--pm`, `init` figures it out automatically, strongest evidence first:

1. A lockfile in the target directory - `yarn.lock`, `pnpm-lock.yaml`, `bun.lock` (or the older `bun.lockb`) or `package-lock.json`
2. Inside a workspace → inherits the workspace's package manager
3. How you invoked the CLI → `bunx alepha init` gives you Bun, `pnpm dlx` gives you pnpm, `npx` gives you npm
4. Running under Bun → uses Bun
5. Otherwise → uses npm

Step 3 reads `npm_config_user_agent`, which every package manager sets when it spawns a binary. It ranks below the lockfile and workspace checks on purpose: an existing project has already made this decision, and reaching for `npx` inside a Yarn repo shouldn't switch it to npm.

## Testing

The test runner comes with `alepha`, so `alepha test` works with nothing to install or configure:

- `alepha test` supplies the defaults (`root`, `globals: true`, tsconfig path aliases, Tailwind) and merges any `test` or `vite.plugins` declared in `alepha.config.ts`
- `test/dummy.spec.ts`: A starter test, also a worked example
- a `"test": "alepha test"` script

## Generated Files

### tsconfig.json

A TypeScript configuration tuned for modern development:

- ESNext target and module system
- Bundler module resolution
- Strict mode enabled

### Vite and Tailwind

`alepha init` writes no `vite.config.ts`. Tailwind (`@tailwindcss/vite`) and the `test` defaults are wired in by Alepha automatically for `alepha dev`, `alepha build` and `alepha test`. Add extra Vite plugins or test options in `alepha.config.ts` when needed:

```typescript check
import { defineConfig } from "alepha/cli/config";

export default defineConfig({
  vite: {
    plugins: [],
  },
  test: {
    env: {
      DATABASE_URL: "sqlite://:memory:",
    },
  },
});
```

A project that keeps its own `vite.config.ts` still works: Vite loads and merges it as usual. On toolchain `bun`, `alepha dev` and `alepha build` read neither it nor the `vite` key: see [Build and dev on toolchain `bun`](/docs/cli-commands-toolchain#build-and-dev-on-toolchain-bun).

### Linting and formatting

`alepha init` writes no `.oxlintrc.json` or `.oxfmtrc.json`. Alepha carries the base configurations of the linter and the formatter inside the framework, so upgrading `alepha` brings new rules and rule fixes to every project automatically. When a project needs to override a rule or formatter option, declare `lint` or `fmt` in `alepha.config.ts` - see [`alepha lint`](/docs/cli-commands-toolchain#lint).

### package.json Scripts

Your package.json gets these scripts:

```json
{
  "scripts": {
    "dev": "alepha dev",
    "build": "alepha build",
    "test": "alepha test",
    "lint": "alepha lint",
    "typecheck": "alepha typecheck",
    "verify": "alepha verify"
  }
}
```

Every script delegates to the `alepha` CLI - there are no raw `tsc` / `vite` / `vitest` / `oxlint` invocations, and they stay the same on both toolchains, because the toolchain comes with `alepha`.

## Workspace Awareness

If you run `alepha init` inside a monorepo workspace package (i.e. there's a workspace root above with its own `package.json`), the command adapts:

- Skips `tsconfig.json` if the workspace root already has it
- Skips package-manager bootstrapping (the workspace already owns it)
- Always skips the project-root files: git init, `AGENTS.md`, `.mcp.json` and `.env.example` (those belong at the workspace root)
- Runs install from the workspace root, not the package

## Expo Detection

If your project has Expo in its dependencies, `init` skips the web scaffolding (browser entry, `src/web/`, Tailwind, public assets) - Expo owns that part of the toolchain. The server and API scaffolding still applies.

## Running Init on Existing Projects

Already have a project? Running `alepha init` with no path argument:

- **Won't overwrite** your existing files
- **Adds missing** configuration and structure files
- **Updates** package.json with Alepha dependencies and scripts
- **Installs** any new dependencies

Use `--force` if you want to regenerate files.

## After Init

```bash
# Start developing
alepha dev

# Check your code
alepha lint
alepha typecheck

# Build for production
alepha build

# Run the full verification pipeline
alepha verify
```

## Tips

**Delete what you don't need.** The scaffold is a starting point, not a contract. An API-only service is `alepha init` followed by `rm -rf src/web`.

**Tests are ready from the start.** Write specs in `test/` and run `alepha test`.

**Pick a package manager and stick with it.** Mixing package managers causes headaches. If you're unsure, Yarn or pnpm are solid choices.

**Check the generated files.** The configurations are sensible defaults, but you might want to tweak them. They're yours now.
