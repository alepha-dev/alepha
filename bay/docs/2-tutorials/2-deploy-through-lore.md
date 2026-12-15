# Deploy through Lore

The server from [Your first app on a VPS](/bay/docs/tutorials-first-app-on-a-vps),
driven from [Lore](/lore/docs/start-introduction) instead of over SSH: Lore
holds the copy of your app, deploys it to the machine, and collects its page
views, Web Vitals and errors.

The machine connects **out** to Lore and holds a websocket open, so no port
opens for it and no SSH access is handed to anyone. SSH keeps working beside it.

You need a Lore account, and everything the first tutorial asks for. Commands
marked **local** run on your machine; **server** commands run as root on the
server.

## 1. Create the app, linked to Lore

**Local:**

```bash
npm create alepha myapp -- --infra lore
cd myapp
npx lore login
npx lore project create myapp
npx lore project capability enable ship --option track
```

`--infra lore` adds `@alepha/lore`, writes a `lore({ project: "myapp" })`
environment into `alepha.config.ts`, and mounts the telemetry module in both
entry files. It deploys through `https://lore.alepha.app` unless you name your
own instance with `--lore-url https://lore.example.com` (and
`npx lore login https://lore.example.com`).

`project create` creates the project with **Deploy apps** on and links the
folder to it (`.alepha/lore.json`), so the commands that follow know the
project; for an existing one, `npx lore project link <slug>` does the same.
`capability enable` adds **Track apps**, which collects the telemetry, and
keeps the options already on.

## 2. Add the machine

**Local:**

```bash
npx lore machine create myvps --label "My VPS"
```

The machine belongs to the project and is lent to it. The command prints the
one line to run on the server, with a one-time token valid 30 minutes:

```txt
Created machine myvps. On the machine, within 30 minutes, run:
  curl -sSL https://alepha.dev/bay/install.sh | sudo LORE_URL=https://lore.alepha.app LORE_TOKEN=mch_enr_... sh
```

## 3. Install Bay, linked

**Server:** Docker first, as in the first tutorial, then the line Lore printed:

```bash
curl -fsSL https://get.docker.com | sh
curl -sSL https://alepha.dev/bay/install.sh | sudo LORE_URL=https://lore.alepha.app LORE_TOKEN=mch_enr_... sh
```

Clear that line from the shell history. On its first start Bay trades the
one-time token for the machine's own and keeps the link open. **Local:**

```bash
npx lore machine get myvps
```

The machine reads `online`, with its Bay version and public IP.

On the server from the first tutorial, where Bay already runs, link it instead
of installing again:

```bash
bay set lore:url https://lore.alepha.app
echo mch_enr_... | bay set lore:token -
bay restart
```

[Lore connector](/bay/docs/guides-lore-connector) covers what the machine
reports and the commands Lore may send it.

## 4. Turn its apps on, from Lore

**Local:**

```bash
npx lore machine config set myvps '{"apps":{"enabled":true,"baseDomain":"apps.example.com"}}'
npx lore machine ingress set myvps --mode caddy --acme-email you@example.com
```

The first sends the machine its configuration, which replaces the server's
`config.json` but for the link to Lore, the secrets it leaves out and the
runner keys that are facts of the host; the second gives it public HTTPS on :80
and :443 through Caddy. Each answers with what it sent
(`Sent configuration revision 1 to myvps`,
`myvps now takes public traffic through caddy`). The same two are on the
machine's **Settings** and **Ingress** tabs, under **Settings → Machines**.

## 5. Deploy

**Local:** `alepha.config.ts` already holds the environment:

```typescript
import { lore } from "@alepha/lore/cli";
import { defineConfig } from "alepha/cli/config";
import { infra } from "alepha/cli/infra";

export default defineConfig({
  plugins: [
    infra({
      environments: {
        production: lore({ project: "myapp", url: "https://lore.alepha.app" }),
      },
    }),
  ],
});
```

```bash
npx alepha deploy --env production
```

The first deploy creates the copy `myapp/production` in Lore, on the one
machine lent to the project. It then builds what the machine runs, pushes the
build to Lore, seals the local secrets into the copy, creates the copy's
telemetry key, and deploys, following the run in the terminal until the machine
reports done. It ends with the address:

```bash
curl https://myapp-myapp.apps.example.com/version
```

On a machine Lore names the copy after the project and the app
(`<project>-<app>`), so two projects' apps never share a name on one machine.
Later deploys reuse the copy. `npx lore deploy -e production` does the same
from the Lore CLI, and `--tag` deploys a stored build without building:
[Deploying an app](/lore/docs/ship-deploying).

## 6. Watch it

**Local:**

```bash
npx lore deploy status -e production
npx lore insights read
npx lore error list
```

`insights read` gives page views, unique visitors, Web Vitals and the error
budget; `error list` gives the app's failures, one row per root cause. The
same is on the project's **Apps** and **Errors** pages, with the server's CPU
and memory on the machine's **Metrics** tab.
[Telemetry](/lore/docs/ship-telemetry) explains each number.

To go back to an earlier release, use **Roll back** on the copy's **Deploy**
tab, or `npx lore deploy rollback --deployment <id>` with a successful run's id.

## 7. Take it down

1. **Remove the app from the server**, through Lore. Bay stops serving it and
   forgets it; its data stays on the server:

   ```bash
   npx lore apps destroy -e production --confirm myapp/production
   ```

   Lore never asks a machine to delete data: with `--purge` it sends nothing
   and prints the `bay apps remove` to run on the server instead, and the
   folder to delete there afterwards.

2. **Forget the copy in Lore.** This deletes its key and everything it
   reported, and Lore refuses it while the server still runs the copy:

   ```bash
   npx lore apps instance delete --app myapp --env production --yes
   ```

3. **Forget the machine**, which Lore refuses while an app, a stack or a job
   still names it. Nothing on the server stops:

   ```bash
   npx lore machine delete myvps --yes
   ```

4. Delete the server with your provider, which is what stops the bill.

## Next

- [Stacks](/bay/docs/guides-stacks): a database or a queue deployed beside the
  app, from Lore.
- [Machines](/lore/docs/project-hosts): lending one machine to several
  projects.
- [A throwaway server, from a shell](/bay/docs/tutorials-a-throwaway-server): the
  same loop with no web page, for a server bought for an hour.
