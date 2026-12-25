# Your first app on a VPS

From nothing to an Alepha app served over HTTPS from a server you rent, in seven
steps. Each step is short and links to the guide that covers it in full.

You need:

- a Linux server with a public IP, on `x64` or `arm64` (any VPS with Ubuntu
  24.04 works), with ports 80 and 443 open;
- root access to it over SSH, with your key;
- Node.js on your machine.

Commands marked **local** run on your machine; **server** commands run as root
on the server.

## 1. Create the app

**Local:**

```bash
npm create alepha myapp
cd myapp
npm run dev
```

The app's name, `myapp`, comes from `package.json` and names everything Bay
creates for it.

## 2. Pick a domain

Bay serves an app under a **base domain**: `myapp.<base-domain>` for
production, `myapp-staging.<base-domain>` for any other environment. Point a
wildcard DNS record at the server:

```txt
*.apps.example.com.  A  203.0.113.10
```

For a quick test with no DNS of your own, a wildcard DNS service that maps an IP
to a name works too: `203-0-113-10.sslip.io` resolves every subdomain to
`203.0.113.10`.

## 3. Install Docker and Bay

Bay runs every app in a container, so the server needs Docker Engine with its
compose plugin. The installer does not set it up. **Server:**

```bash
curl -fsSL https://get.docker.com | sh
```

Then Bay, with the address the certificate authority writes to:

```bash
curl -sSL https://alepha.dev/bay/install.sh | BAY_INGRESS=caddy BAY_ACME_EMAIL=you@example.com sh
```

The installer sets up Bun and Bay, creates the `bay-control` group, writes the
systemd unit `/etc/systemd/system/bay.service` and starts it. It ends with:

```txt
Group bay-control created: add a deploy user to it to reach the control socket
Bay service started (/etc/systemd/system/bay.service)
```

`BAY_INGRESS=caddy` gives the server public HTTPS on :80 and :443 through a
Caddy that Bay runs and configures itself, with a Let's Encrypt certificate for
each domain an app answers on. On a Bay installed without it:

```bash
bay set apps:ingress:caddy:acmeEmail you@example.com
bay set apps:ingress:mode caddy
```

[Installation](/bay/docs/guides-installation#install) lists what the installer
writes and the variables it takes.

## 4. Turn apps on

A new Bay runs no apps until it is told to. **Server:**

```bash
bay set apps:baseDomain apps.example.com
bay set apps true
bay doctor
```

Each `bay set` checks the value, writes `/etc/bay/config.json` and reloads the
running Bay (`apps:enabled set, Bay reloaded`). `bay doctor` prints one line
per check; you want `ok` on `apps.docker`, which names Docker's version, and on
`apps.ingress`, which reads `caddy: 0 domain(s), 0 certificate(s)` until the
first deploy. Bay starts Caddy when apps turn on, so run it again if
`apps.ingress` says Caddy is not running yet. It exits non-zero on any `FAIL`.
[Modules](/bay/docs/guides-installation#modules) lists what else Bay can run.

## 5. Give a user the right to deploy

Deploys run over SSH as an ordinary user in the `bay-control` group, which may
open Bay's control socket, `/run/bay/control.sock`. Membership of that group
**is** the permission: there is no token.

**Server:**

```bash
useradd -m -s /bin/bash -G bay-control deploy
install -d -m 700 -o deploy -g deploy /home/deploy/.ssh
install -m 600 -o deploy -g deploy ~/.ssh/authorized_keys /home/deploy/.ssh/authorized_keys
```

This lets every key that opens root's account open `deploy`'s too; copy only
your own key if root accepts others.

**Local:**

```bash
ssh deploy@203.0.113.10 'groups; bay apps list'
```

You want `bay-control` among the groups, then `no apps`, with no permission
error. [Grant a user the right to deploy](/bay/docs/guides-installation#grant-a-user-the-right-to-deploy)
covers an existing user.

## 6. Deploy

**Local:** in `alepha.config.ts`:

```typescript
import { defineConfig } from "alepha/cli/config";
import { bay, infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: bay({ host: "deploy@203.0.113.10" }),
      },
    }),
  ],
});
```

```bash
npx alepha infra login --env production
npx alepha deploy --env production
```

`infra login` checks the key, the group and Bay itself with a real
`bay apps list`, and changes nothing. `deploy` builds the app, packs it with its
migrations, and streams it over SSH into `bay apps deploy`, which starts the
release in a container, waits until it is healthy, then switches traffic to
it. The deploy prints the address, and the app answers there:

```bash
curl https://myapp.apps.example.com/version
```

Caddy asks for the domain's certificate when the app first answers on it, so
give the first `curl` a few seconds. `/version` reports the app's name,
version, build date and runtime.

Secrets come from `.env.production`, limited to the keys the app declares, and
from `.env.production.local`, whose keys are all sent, declared or not. Neither
file sends a `VITE_*` key, nor one the platform decides, such as `DATABASE_URL`
or `LOG_LEVEL`. Migrations run when the app starts.
Both are covered in [Bay Deployment](/docs/guides-deployment-bay#secrets).

## 7. Watch it, then take it down

**Local:**

```bash
npx alepha infra status --env production
ssh deploy@203.0.113.10 'bay apps status myapp/production'
ssh deploy@203.0.113.10 'bay apps logs myapp/production --lines 200'
```

`bay apps status` gives the app's state, release, domains and limits; `bay apps
logs` the tail of its output, a line on stderr marked `!`. To go back to an
earlier release, deploy it again: a release that never becomes healthy is never
switched to, and the one serving keeps serving.
[Operating](/bay/docs/guides-operating) covers logs, restarts and upgrades.

When you are done:

```bash
npx alepha infra down --env production
```

It asks for confirmation; `--yes` skips the question in a script. It runs
`bay apps remove`: Bay stops serving the app and forgets it, while its
database, uploads and `.env` stay on the server, in
`/var/lib/bay/apps/myapp-production`. Then delete the server with your
provider, which is what stops the bill.

## Next

- [Deploy through Lore](/bay/docs/tutorials-deploy-through-lore): the same
  server, driven from Lore, with telemetry.
- [Backups](/bay/docs/guides-backups) before the app holds data you care about.
- [Stacks](/bay/docs/guides-stacks) to run a database or a queue beside the app.
