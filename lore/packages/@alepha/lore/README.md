# Alepha @alepha/lore

The Lore client for Alepha apps: the sigil reporter, and the CLI that talks to a Lore instance.

## Installation

```bash
npm install @alepha/lore
```

Everything an Alepha app needs to talk to [Lore](https://alepha.dev/lore), in
subpaths that no host installs for the same reason.

|                                    |                                                                                                                                                 |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `@alepha/lore/sigil`               | the reporting half. A running app pushes page views, Web Vitals and errors to a sink.                                                           |
| `@alepha/lore/cli`                 | the command half. A build or a CI job pushes a record of what it produced into a project.                                                       |
| `@alepha/lore/client`              | a typed client of a Lore instance, for provisioning from code.                                                                                  |
| `@alepha/lore/csv`                 | CSV in and out of a table folio (`FolioCsv`), the format Lore and the CLI share.                                                                |
| `@alepha/lore/personas`            | persona sign-in: the route Lore's sign-in links open, and the account each persona gets.                                                        |
| `@alepha/lore/personas/cards`      | the persona picker a local build shows on its login page (needs `@alepha/ui`).                                                                  |
| `@alepha/lore/playwright`          | the reporter that records tagged end-to-end tests as use case runs.                                                                             |
| `@alepha/lore/playwright/fixtures` | `loginAs`, which signs a test in as a persona.                                                                                                  |
| `@alepha/lore/usage`               | `SessionUsageReader`: what each model call cost, read from the text of an agent's local session log (shared by `lore quest usage add` and Bay). |

The package is not part of the framework, and that is deliberate: Lore is a
superset of Alepha, so no Lore code belongs inside `alepha` itself. Both halves
live together because they share one answer to "where is Lore, and how do I
authenticate to it".

## Integration

```ts
import { AlephaSigil } from "@alepha/lore/sigil";

alepha.with(AlephaSigil);
```

Then set one server-side variable:

```
SIGIL_KEY=sg_my-project_…
```

That is the whole enrolment. The key is the only secret and the only required
variable: it authorises the reporting _and_ names the project reported into.
The app reports to `https://lore.alepha.app` unless `SIGIL_SINK` names another
Lore; Lore sets both on the copies it deploys.

⚠️ **Where the key comes from changed in Lore; what the app does with it did
not.** A key is minted from one deployed copy's Settings tab rather than from a
project-level enrol page, so `SIGIL_KEY` names a copy of your app rather than
the app as a whole. Nothing in a deployed app needs updating: the key still
carries its own project, which copy reported is read from the token's hash
rather than declared by the app, and the pairing of an app with an environment
is bookkeeping on Lore's side that this package never sees.

Its absence is a supported mode rather than a misconfiguration. Without a key
the module still captures, and aggregated errors go to the app's own logger
instead. That is the headless case: an app that must not phone home to
anything.

### The optional four

|                       |                                                                                 |
| --------------------- | ------------------------------------------------------------------------------- |
| `SIGIL_SINK`          | origin of the sink. Defaults to `https://lore.alepha.app`; set it to self-host. |
| `SIGIL_CONFIG`        | JSON object of switches over what to collect. Every field optional.             |
| `SIGIL_SALT`          | overrides the secret salting the visitor hash. Falls back to `APP_SECRET`.      |
| `SIGIL_SALT_ROTATION` | how long one visitor hash lives: `month` (the default), `week` or `day`, UTC.   |

`SIGIL_CONFIG` turns things off, with one exception:

```
SIGIL_CONFIG={"vitals":false,"feedbackButton":"hidden"}
```

Fields: `analytics`, `blights`, `vitals`, `feedback` (booleans, all default
true), `feedbackButton` (a corner, or `hidden`), `feedbackButtonShape`
(`circle`, `pill` or `tab`), `feedbackButtonTheme` (`indigo`, `red`, `ink` or
`light`), and `feedbackButtonExcludedPaths` (path globs the button stays off).

The exception is `reportOutsideProduction` (default `false`), which turns
something **on**. Both halves are production-only: a key is a credential, not
permission to report from a laptop, and without the gate every `alepha dev`
session counted as traffic on the project's dashboard. A staging deployment
proving its enrolment sets `{"reportOutsideProduction":true}`, which turns the
server half on and says so at boot. The browser half does not read it.

It is deliberately an environment variable rather than something fetched from
the sink. A config fetched at runtime cannot survive a serverless isolate, which
discards the cache between requests and so pays the round trip in front of the
first byte of every cold page, and it cannot survive a prerender, which bakes
the answer into HTML at build time and leaves you with a kill-switch that needs
a redeploy.

### The app tells the sink what it resolved

The flip side of not fetching: the sink knows what it RECEIVES and nothing about
what the app DECIDED, so an app quietly sending nothing and a sink quietly
refusing it look identical from the sink's side. Every delivered batch therefore
carries a `config` field holding the **resolved** configuration - after defaults,
so an app that sets nothing still reports a full answer.

It is a claim, not a fact. Anyone holding a sigil token can put anything there,
so a sink must treat it as something to display beside its own record of what it
accepts, never as an input to a gate. Shown side by side, "this app is sending
vitals and the sink is refusing them" becomes visible instead of silent.

Optional in both directions: an older client sends nothing, and that reads as
"has not told us" rather than as off.

## The key names the project

A token is shaped `sg_<project>_<secret>`. The slug is not a second credential
and protects nothing: it is already public, printed into the feedback link on
every page the app renders. What it buys is that the app can address its own
project without asking the sink first, which is what removes the last round trip
from a cold render.

Nothing on the wire carries it. The envelope has no project field, and the sink
resolves one from the token alone, so an app cannot report into a project its
credential does not name.

A key minted before this format keeps working. It reports normally and loses
only the feedback link, since the link is the one thing the slug was ever for.
Rotate it on the sink to get one back.

## The browser never holds the key

The browser posts to `/api/sigil/ingest` on the app's own origin, and the app
forwards to the sink server-to-server. So the enrolment key stays on the server,
there is no CORS to configure, and no third-party origin appears in the page.

Visitor identity is a hash over the request's host, address and user-agent (or
the user id when someone is signed in), salted with a secret that never leaves
the server and rotated every period: a UTC calendar month by default, a week or
a day with `SIGIL_SALT_ROTATION`. An IPv6 address is cut to its /64 before
hashing. Each report names the period its hash belongs to, and the sink erases
the hash once that period has ended. No cookie, no local storage, nothing that
follows a person between sites or past one period.

On Cloudflare Workers, each report also carries the visitor's network: the
autonomous system number and name of the address, such as
`AS13335 Cloudflare, Inc.`, read from the request's `cf` object. It tells a
visit from a hosting provider from one from a home connection. Off Workers the
field is absent.

## The feedback button mounts itself

Importing the module is the whole integration: `<SigilRoot />` is pushed into
the root component list, and it renders nothing unless there is a feedback URL
to offer and the current path is not excluded.

An app that would rather place the link itself sets `feedbackButton` to `hidden`
and reads the URL directly:

```tsx
import { useFeedbackUrl } from "@alepha/lore/sigil";
```

`useFeedbackUrl()` returns the URL and nothing else, and `<SigilRoot />` hides
itself when there is none, so the two never fight.

## Error grouping

Errors are aggregated by fingerprint before they leave the process, with stack
frames normalized so that bundle hashes and `:line:column` do not split one
fault into a new group on every deploy. What reaches the sink is a count per
fingerprint, not one payload per occurrence, which is what keeps storage bound
by how many distinct faults exist rather than by how much traffic you have.

## Persona sign-in

Personas are declared in Lore: a name, a title, a picture, the app's `$role`
they play. `@alepha/lore/personas` lets the app sign them in with no
password, from Lore's **Open as**, from an end-to-end test, and on a local
build an agent tests, from a picker on the login page.

```ts
import { AlephaLorePersonas } from "@alepha/lore/personas";

alepha.with(AlephaLorePersonas);
```

The app declares only its roles, through `$realm` of `alepha/api/users`; an
app with no such realm refuses to start with this module, saying why. Its
telemetry key reports those roles to Lore, which offers them when a persona's
role is picked. Lore turns sign-in on per copy by writing two variables into
its environment, `LORE_PERSONA_KEY` and `LORE_PERSONA_MODE=agents`; without
them the route answers 404 and nothing else changes. A deployed copy signs a
persona in only through a link Lore minted: there is no picker anyone
reaching its login page could use, and `LORE_PERSONA_MODE=public` refuses to
start, naming `agents`.

- **`GET /_lore/persona?ticket=…`** opens a sign-in link Lore minted: signed
  with the copy's key, valid about 60 seconds, used once, carrying the persona
  itself and where to land. The response is not cached and sends no referrer.
- **The account is the persona's own.** It is found by an identity of
  provider `lore-persona`, never by e-mail; created on first use with no
  password, then kept in line with the persona (e-mail, name, role). An
  e-mail already used by another account refuses the sign-in, naming it: an
  existing account is never signed into.
- **The app's own setup** goes in a hook, which runs once the account exists
  and before the session opens; throwing refuses the sign-in:

```ts
class Personas {
  onPersona = $hook({
    on: "lore:persona:signIn:before",
    handler: async ({ user, persona }) => {
      // persona.attributes: the key/value pairs set on the persona in Lore
    },
  });
}
```

- **On a protected copy** the route stays open, since the link is its own
  credential, and a valid link also passes the site gate: the browser that
  follows it reaches the rest of the copy.
- **Replays**: a link's id is kept in the app's cache until the link expires,
  and a second use is refused. Where the cache is per isolate (a memory cache
  on Cloudflare Workers), a replay on another isolate inside that minute is
  accepted: the link leaves the address bar at once through the redirect, and
  is never sent on as a referrer.

### The login page picker

```ts
import { AlephaLorePersonaCards } from "@alepha/lore/personas/cards";

alepha.with(AlephaLorePersonaCards);
```

On a local build in `local` mode (below), the login page of
`@alepha/ui/auth` shows, inside the sign-in card under its form and an "or",
a **Sign in as a persona** button drawn like the external providers' (in
their group when there are some). It opens the list of the personas of
`LORE_PERSONAS`: picture, name and title. Picking one posts its id to
`/_lore/persona`, which signs it in; a post, so another site cannot sign a
visitor in with a link. A persona without a picture shows initials. In any
other mode the picker renders nothing, and the post answers 404.
`@alepha/ui` is an optional peer, needed by this subpath alone.

### On a local build

An agent testing or exploring the app plays a build of its own, never a
deployed copy. Lore's test and explore prompts carry the environment to start
the built server with: a throwaway `APP_SECRET` and `LORE_PERSONA_KEY`,
`LORE_PERSONA_MODE=local`, `LORE_PERSONAS` (the personas the run plays),
`SERVER_HOST=127.0.0.1` and an empty site gate. `local` mode refuses to
start unless `SERVER_HOST` is a loopback address (`127.0.0.1`, `::1` or
`localhost`), so it never runs where somebody else could reach it. A loopback
bind alone is not enough behind an HTTP proxy on the same machine, so the
picker is shown, and its post accepted, only for a request with no proxy
header (`Forwarded`, `Via`, `X-Forwarded-For`, `-Host`, `-Proto`, `-Port`,
`-Server`, `-Prefix`, `X-Real-IP`, `CF-Connecting-IP`, `True-Client-IP`) and a
`Host` of `127.0.0.1`, `::1` or `localhost`; anything else gets no picker and
a 404. A plain TCP forwarder adds no header and lets its client pick the
`Host`: never forward a port of a `local` build. The agent then signs in on
the login page: through the picker when the app installs
`AlephaLorePersonaCards`, or else by posting the same form, `persona` (the
persona's Lore id) and `redirect`, to `/_lore/persona` from a page of the app.
`AlephaLorePersonas` alone is all an app needs; no ticket is minted.

### In end-to-end tests

```ts
import { expect, test } from "@alepha/lore/playwright/fixtures";

test("lists the code @U7 @C1", async ({ page, loginAs }) => {
  await loginAs(); // the first persona of #U7; loginAs("A3") or loginAs("Léa")
  await page.goto("/promotions");
});
```

`loginAs` asks Lore for a sign-in link and opens it in the test's page. It
reads `LORE_URL`, `LORE_API_KEY`, `LORE_PROJECT`, `LORE_APP` and `LORE_ENV`,
like the reporter. The key is an API key of yours: an agent job's key works
on Lore's MCP only, and is refused with that reason. `saveStorageState`
signs a persona in once, for a setup project whose tests start signed in.

## The CLI half

`@alepha/lore` ships a `lore` binary. It is what a pipeline runs, and it needs
no `alepha.config.ts`, no plugin registration and no project of its own:

```bash
npm i -g "@alepha/lore"

lore login https://lore.example.com # sign in, and make it this machine's instance
lore whoami                         # which instance and project, and as whom
lore quality push -p my-project     # coverage and test totals
lore artifacts push --tag 1.2.3     # the build itself
```

`LORE_PROJECT` names the project, `-p` (or `--project`) overrides it for one
invocation, `LORE_URL` names the instance, and `LORE_API_KEY` carries the
secret. A CI workflow names the project once, at the workflow level, so no
step can forget it, and gives `LORE_URL` and `LORE_API_KEY` to the steps that
run `lore`:

```yaml
env:
  LORE_PROJECT: my-project
```

No credential ever lands in a committed file. The project slug is not a
credential - it is in every URL Lore serves.

⚠️ It still assumes an **Alepha** project. `quality push` reads the coverage
and test reports `alepha test --coverage` writes, and `artifacts push` refuses
a `dist/` with no `manifest.json`. It is not a general-purpose CI reporter.

Inside a repository that already depends on `@alepha/lore`, the package manager
links the binary and `yarn lore ...` works with no global install.

### Which instance, in which order

A command talks to the first of:

1. `LORE_URL`.
2. The instance in the nearest `lore.json`: the one in `project` when it is an
   address (`https://lore.example.com/acme`), else `url`. `lore project link`
   writes the file, and `alepha init --infra lore` does when the project or the
   instance is not the default one, or the app is a package of a monorepo. A
   repository that commits it works for anyone who clones it.
3. The instance of the last `lore login <url>`, kept in
   `~/.alepha/lore-instance.json`.
4. `https://lore.alepha.app`.

`alepha deploy` reads `LORE_URL`, then `lore({ url })`, then
`lore.json`, then the default, and never the last login, so a deploy cannot follow whatever someone signed into last.

### Which project, in which order

1. `--project <slug>` (or `-p`).
2. `LORE_PROJECT`.
3. The nearest `lore.json`.
4. The `name` in the repository's `package.json`, slugified.

`alepha deploy` reads `lore({ project })` after `LORE_PROJECT`, so a bare
`lore()` is enough when the package is named like the project.

### Which credential, in which order

`LORE_API_KEY` names no host, so the `lore` binary sends it only to the
instance `LORE_URL` names, or to the default one. With a key set and the
instance coming from a
`lore.json` or the last login, it refuses: a cloned repository's
`"url"` must not collect the key of whoever runs `lore` in it.

1. `LORE_API_KEY`, which is what CI has.
2. A device-flow token cached for this hostname, which is what a laptop has
   after `lore login`. An expired one is refreshed first, when it carries a
   refresh token.
3. An error naming both.

⚠️ **Nothing ever starts a login on its own.** There is no human on a CI runner
to approve a device code, so a job that fell into that flow would poll until it
timed out and then fail for a reason its log does not explain. A missing
credential is a fast error instead, and `lore login` refuses to run in CI
at all.

The key wins over a cached token on purpose: a machine holding both is a laptop
with a key exported for a one-off, and the explicit thing somebody just typed
should be the one that is used.

### `login`, `logout` and `whoami`

`login <url>` runs the OAuth 2.0 device flow (RFC 8628) against that instance:
it prints a code and a URL, you approve it in a browser, the token is cached
under `~/.alepha/credentials.json`, and the instance becomes the one a bare
command talks to. `login` alone signs in again to the current one, or to
`https://lore.alepha.app` when there is none. `whoami` prints the instance
and the project, what named each, and the account.

A login renews itself. Lore's access tokens last fifteen minutes, and the
refresh token cached beside one is traded for a fresh token whenever a command
finds it expired. You sign in again only once Lore has ended the session: after
30 days without a command, 180 days at most, or when the session is revoked. A
refused refresh forgets the cached login and asks for `lore login`; an
unreachable instance keeps it for the next try.

The URL is `/oauth/device` on the Lore instance, a page `alepha/api/oauth`
serves itself. Sign in if it asks, check that the code it shows matches the
one in your terminal, and choose Allow. Choose Deny for a code you did not
start yourself: the token belongs to whoever approves it, so approving
somebody else's code hands them your account.

Tokens are kept **per hostname**, so a self-hosted instance named by `LORE_URL`
gets its own entry - a token minted by one is worthless to the other, and
sending it would hand a credential to a host that was never meant to see it.
`logout [url]` forgets one hostname, and the current instance if it was that
one, and says so when there was nothing to forget.

⚠️ The credentials **directory** is created `0700`. The file itself takes
whatever the umask allows, so the directory is what protects it, the same way
`~/.ssh` does.

### `artifacts push`

Packs the current build and stores it in the project's registry, addressed by
sha256.

It packs for you. `alepha pack` stays for anyone who wants the file, but
requiring it as a separate step means the tarball on disk and the build in
`dist/` can differ, and the push would happily ship the older one - a stale
artifact that deploys cleanly and runs the wrong code.

| flag        |                                                                           |
| ----------- | ------------------------------------------------------------------------- |
| `--tag`     | Version this build is named by. Defaults to `latest`.                     |
| `--app`     | What it is filed under. Defaults to the slugified `name` in package.json. |
| `--force`   | Move a pinned tag that already holds different bytes.                     |
| `--project` | Override the project for this invocation.                                 |

⚠️ **There is no `--runtime`, and there never will be.** Lore reads it from the
artifact's own `dist/manifest.json`. A flag would eventually disagree with the
manifest, and the manifest is the artifact's own claim about itself. It is also
why nothing parses the filename: `1.2.3` names one release that may carry a
workerd build and a node build, and both land under that one tag.

`latest` is the only tag whose bytes may change. Pushing it replaces it in
place, which is the whole retention policy - one row and one stored object, no
sweep job. Every other tag is write-once; `--force` exists for "tagged the wrong
commit".

The digest is printed on success, and written to `$GITHUB_OUTPUT` when GitHub
Actions provides one. A tag can be moved by another job and a digest cannot, so
a later step meaning to deploy exactly these bytes should read the second.

A push that cannot happen exits non-zero. There is no `--soft`: the safety
belongs where the command runs, and the CI step that runs it gates no deploy.

### `secrets`

A deployed copy's secrets live in Lore, sealed, one set per copy. Every deploy
uploads the whole set, so the machine that runs a deploy needs no value at all:
a CI job holds `LORE_API_KEY` and nothing else.

```bash
lore secrets set STRIPE_SECRET_KEY=sk_live_... --app platform --env production
lore secrets set STRIPE_SECRET_KEY --app platform --env production   # value from $STRIPE_SECRET_KEY
lore secrets set --file .env.production --app platform --env production
lore secrets list --app platform --env production                    # keys, masked
lore secrets unset STRIPE_SECRET_KEY --app platform --env production
```

| command               |                                                                              |
| --------------------- | ---------------------------------------------------------------------------- |
| `set KEY=VALUE`       | One secret. Everything after the first `=` is the value.                     |
| `set KEY`             | One secret, its value read from `$KEY`: out of shell history, and CI-shaped. |
| `set --file <dotenv>` | Every key of the file, `SIGIL_KEY` and empty values aside.                   |
| `list`                | The keys, with Lore's masked prefix.                                         |
| `unset KEY`           | Removes one.                                                                 |

A change applies on the copy's **next deploy**.

⚠️ **`--env` is required, and never guessed.** `deploy` falls back to
`LORE_ENV` and to an app's only copy; these do not, because `set --file
.env.staging` in an app whose only copy is production would write staging's
secrets into production without the word ever appearing on screen. A copy that
does not exist is refused, never created.

⚠️ **A file import leaves `SIGIL_KEY` alone.** Lore mints each copy's sigil and
stores its key; an env file carrying an older one would point the copy at
another sigil. `set SIGIL_KEY=...` one by one still overrides it.

A value is never printed, by any of the three. When Lore refuses a key (a name
the platform owns, like `R2_BUCKET_NAME`, or an oversized value), the rest of a
file is still set and the command then fails naming each refusal.
