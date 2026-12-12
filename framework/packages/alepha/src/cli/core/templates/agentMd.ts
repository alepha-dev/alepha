/**
 * `saas` adds `## Identity`: the structure table below states there are no
 * variants, which stops being true the moment the preset puts a `Realm.ts`
 * next to `index.ts` and mounts three routers that declare pages no file in
 * `src/web/` mentions. An agent working from the unqualified table looks for
 * the admin console in `AppRouter.ts`, does not find it, and writes a second
 * one.
 */
export const agentMd = (
  opts: {
    saas?: boolean;
    /**
     * The rules `alepha check` enforces, from `ConventionRegistry`: the
     * section is generated, so it never names a rule that does not exist.
     */
    conventions?: Array<{ id: string; description: string; fix: string }>;
  } = {},
): string => {
  const conventions = opts.conventions?.length
    ? `## Conventions

\`alepha check\` enforces these over the whole project, and \`alepha verify\`
runs it between lint and typecheck. Each line is the rule id, what it refuses,
and what to write instead:

${opts.conventions.map((rule) => `- \`${rule.id}\`: ${rule.description} ${rule.fix}`).join("\n")}

A line that is a genuine exception carries an exemption on the line above it,
with its reason, which is mandatory: \`// alepha-allow <rule>: <reason>\`. This
list was written by \`alepha init\`; \`npx alepha check --list\` prints the rules
of the installed version. Run \`npx alepha check --json\` for the findings as data.

`
    : "";

  const saas = opts.saas
    ? `
## Identity

This project uses the \`saas\` preset, so \`@alepha/ui\` provides the identity
surface, registered in \`src/web/index.ts\`:

| Surface                  | Declared by     | Source                 |
| ------------------------ | --------------- | ---------------------- |
| \`/auth/*\`                | \`AuthRouter\`    | \`@alepha/ui/auth\`      |
| the account dialog       | \`AccountDialog\` | \`@alepha/ui/account\`   |
| \`/admin/*\`               | \`AdminRouter\`   | \`@alepha/ui/admin\`     |

**These screens are not in \`src/web/\`.** Don't write your own login, account
or admin screen - extend them instead: \`$pageAdmin\` adds an admin page, and
\`$settingsSection({ dialog: <AccountDialog>.dialog, ... })\` adds an account
section (take \`order\` 100-999 in your own \`group\`).

The account is a **settings dialog** over the current page, not a route: the
user menu opens it, and a link made outside the app opens it with
\`?account=<section>\` (\`/?account=sessions\`). \`DialogProvider\` draws it, so
keep the one in \`src/web/components/Layout.tsx\`. \`/admin\` is a **root shell**
with its own sidebar and topbar; never put \`AdminRouter.layout\` in your own
layout's \`children\`. Options go through \`adminRouterOptionsAtom\` /
\`accountDialogOptionsAtom\` (\`hide\`, section props), set with
\`alepha.set(...)\` from **both** \`main.server.ts\` and \`main.browser.ts\`.

\`src/api/Realm.ts\` is the switchboard for all of it:

- \`settings.adminEmails\`: the first registration matching one of these is
  promoted to admin. It reads \`ADMIN_EMAIL\`; init wrote your
  \`git config user.email\` into \`.env\`, so registering with that address
  locally makes you admin. Every deployed environment must set its own \`ADMIN_EMAIL\`, and one
  that does not promotes nobody.
- \`features\`: \`apiKeys\` is on; \`notifications\`, \`avatars\`,
  \`parameters\` and \`oauth\` each need a provider first. Turning one on
  registers its module _and_ makes its admin/account screens appear. Audits
  and jobs are not features: they always run.
- \`verifyEmailRequired\` / \`verifyPhoneRequired\` / \`resetPasswordAllowed\`
  each need \`features.notifications\`, because each completes by sending a
  code. Setting one without it refuses to boot rather than running with the
  setting quietly ignored.

Pages hide themselves when the action behind them is missing from
\`/api/_links\`, so a missing nav entry means the module is not mounted, not
that the page is broken.
`
    : "";

  return (
    `# AGENTS.md

This is an **Alepha** project.

**Before writing Alepha code, run \`npx alepha docs\`.** It prints the index of
the Alepha documentation for the version this project installed, word for
word and offline: \`npx alepha docs <slug>\` prints a page,
\`npx alepha docs '$entity'\` a primitive's reference, and
\`npx alepha docs --grep <text>\` searches every page. The same pages are plain
markdown in \`node_modules/alepha/docs/\` (and \`node_modules/@alepha/*/docs/\`),
for agents that grep.

**To see the running app, use the \`alepha mcp\` server**, registered in
\`.mcp.json\`; an agent that does not read that file starts it with
\`npx alepha mcp\`. It finds the app \`alepha dev\` runs, maps its actions and
entities, reads its logs, emails and rows, and calls an action as a test user.

## Structure

Every Alepha project has the same layout. There are no variants: put new
code where this table says it goes. Directories marked \`(create)\` are not
scaffolded, because there is nothing to put in them yet; create them under
that exact name when you write the first file.

\`\`\`
src/
├── api/                  # Backend
│   ├── controllers/      # $action endpoints
│   ├── services/         # Business logic            (create)
│   ├── entities/         # $entity definitions       (create)
│   ├── schemas/          # Request/response schemas${
      opts.saas
        ? `
│   ├── Realm.ts          # $realm: auth settings & features`
        : ""
    }
│   └── index.ts          # ApiModule ($module)
├── web/                  # Frontend (React, SSR)
│   ├── components/       # React components
│   ├── AppRouter.ts      # $page routes
│   └── index.ts          # WebModule ($module)
├── main.server.ts        # Server entry
├── main.browser.ts       # Browser entry
└── main.css              # Tailwind entry
\`\`\`

\`src/api/\` and \`src/web/\` each have an \`index.ts\` exporting the \`$module\`
that groups everything below it: register new services there. The
subdirectories are plain folders; they have no \`index.ts\` of their own.

Tailwind is already wired up by Alepha: style with utility classes, don't add
another CSS framework. The scaffolded home page renders \`GettingStarted\` from
the framework and carries no classes of its own, so there is no house style to
match: the first component you write sets it.

\`alepha test\` supplies the Vitest defaults (\`root\`, \`globals: true\`, path
aliases, Tailwind). Put any extra Vite plugins under \`vite.plugins\` and any
Vitest overrides under \`test\` in \`alepha.config.ts\` rather than adding a
\`vite.config.ts\` or \`vitest.config.ts\`.

## Environment

\`.env.example\` is the committed list of variables; \`.env\` is gitignored.
\`alepha dev\` creates \`.env\` from the example on its first run when there is
none, as on a fresh clone, and never overwrites one: put your local values there.

\`APP_SECRET\` is not optional in production once the app signs anything
(sessions, tokens, signed cookies): it refuses to start without it, because the
built-in default is public and would let anyone forge authentication tokens.
Generate one with \`openssl rand -hex 32\`.

## Content Security Policy

The app sends a strict CSP, set in \`src/main.server.ts\`
(\`contentSecurityPolicy: {}\` on \`helmetOptions\`), in \`alepha dev\` too. The
browser runs no inline script and loads no script, frame, image or connection
from another origin unless the policy allows it; the framework adds what its
own scripts need. A third-party script, a remote image or an API on another
host that is blocked (a \`Content Security Policy\` error in the console) is
fixed by allowing it, never by adding \`'unsafe-inline'\`:

\`\`\`ts
alepha.inject(ServerHelmetProvider).addCspSource("img-src", "https://cdn.example.com");
\`\`\`

An inline script of your own goes in a \`$head\` given a literal object (it is
allowed by its hash), or reads \`ServerHelmetProvider.cspNonce()\` when its
content changes per request.

## Rules

- Always check \`node_modules/alepha/src/\` before suggesting npm packages
- Use \`protected\` instead of \`private\` for class members
- Import with file extensions: \`import { User } from "./User.ts"\`

${conventions}## Commands

\`\`\`bash
alepha lint              # Format and lint
alepha check             # Alepha's conventions (see Conventions)
alepha typecheck         # Type checking
alepha test              # Run tests
alepha build             # Build
alepha infra plan        # Show planned cloud topology (requires configured infra)
alepha deploy            # Provision + deploy to a configured environment
alepha infra status      # Inspect deployed resources
\`\`\`
${saas}
## Testing

- Specs live in \`test/\`, named \`*.spec.ts\`.
- Run with \`alepha test\` (Vitest, embedded in alepha: nothing to install).
- \`test/dummy.spec.ts\` is the starting example; \`Alepha.create()\` is the
  entry point and \`.inject(...)\` resolves providers.

## Cloud deployment (Cloudflare Workers)

Add the \`infra\` plugin to \`alepha.config.ts\` to manage cloud
provisioning, deploy, secrets, and DB migrations end-to-end:

\`\`\`ts
import { defineConfig } from "alepha/cli/config";
import { cloudflare, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: cloudflare({
          domain: "yourapp.com",
          // jurisdiction: "eu",       // optional: EU data residency
        }),
      },
    }),
  ],
});
\`\`\`

Then: \`alepha deploy\` (production by default). Cloudflare can open login automatically; \`alepha infra login --env production\` probes credentials explicitly. Environment names are explicit keys, selected with \`--env\`.

Built-in adapters are \`cloudflare\` and \`bay\`; external factories are supported.
Cloudflare provisions D1 (or Hyperdrive for Postgres), KV, R2 and Queues.
Secrets are selected from declared keys and the selected environment files.
\`alepha infra deploy\` authenticates and deploys an existing artifact only;
Bay's remote provisioning and startup migrations still happen.

\`alepha init --infra cf\` writes a Cloudflare production config, without
credentials, when the project has no \`alepha.config.ts\` yet; on an existing
one it refuses and prints the snippet to add. Omit it for local-only
development. Plain \`alepha build --runtime workerd\` is credential-free, while
\`alepha infra build\` may look up cloud bindings.

## Builds and local checks

Build runtime slices with \`alepha build --runtime node,workerd\`. The first
slice is primary. \`alepha pack\` archives dist/, \`alepha compile\` creates
a Bun binary, and \`alepha image\` creates a container image.

Run lint, typecheck, tests and \`alepha db migrations check\` during development.
Run build and the project's integration checks separately before deployment.
Use the project's configured verification pipeline and read its CI results;
a passing local check does not prove that deployment or SSR works.

## Documentation

- Docs for the installed version: \`npx alepha docs\`, or the files in
  \`node_modules/alepha/docs/\`
- Framework source: \`node_modules/alepha/src/\`
- Site, latest release only: https://alepha.dev/llms.txt
`.trim() + "\n"
  );
};
