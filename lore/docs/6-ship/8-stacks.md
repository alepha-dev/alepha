# Stacks

A stack is a group of services deployed together from one `compose.yml` onto a
[machine](/lore/docs/project-hosts) running
[Bay](/bay/docs/guides-introduction): a database, a queue, an analytics tool,
your own images. Lore stores the file and its revisions, holds its variables,
and tells the machine what to run. The services can be built with anything:
nothing in a stack needs Alepha.

This page covers Lore's side. The file's format, and what Bay does with it,
are in [Stacks](/bay/docs/guides-stacks) in the Bay documentation.

## Turning it on

Stacks are the **Deploy stacks** option of the Ship capability, off by default, in
**Settings ▸ General ▸ Capabilities** (see
[Capabilities](/lore/docs/project-capabilities)). It adds **Stacks** to the
sidebar.

A stack needs somewhere to run: a machine lent to the project that runs apps
(`apps.enabled` in its [configuration](/lore/docs/project-hosts#configure-it)).
Only a machine runs stacks.

Reading takes `app:read`, which the default Member rank holds. Everything that
changes something takes `deploy:manage` and the option on. So does reading a
service's logs, because logs can hold what an app printed. Turn the option off
and your stacks stay, readable, for when it comes back.

⚠️ Two things need the **Deploy apps** option as well, which is off by default:
deploying one app service alone, and storing a registry credential.

## Stacks, environments and revisions

| Word        | What it is                                                                                          |
| ----------- | --------------------------------------------------------------------------------------------------- |
| Stack       | A name, unique in the project, and a default machine. Lowercase letters, digits, hyphens, up to 64. |
| Environment | One running copy of the stack, such as `production`, addressed as `<stack>/<env>`.                  |
| Revision    | One numbered upload of the Compose file, with the files it references. A stack has many.            |
| Member      | An [app instance](/lore/docs/ship-instances) that runs as one service of an environment.            |

```mermaid
flowchart LR
  Revision[Revision 3] -->|deploy| Env1[crm/production]
  Revision -->|deploy| Env2[crm/staging]
  Env1 --> Machine1[Machine]
  Env2 --> Machine2[Machine]
```

An environment deploys to its own machine if it names one, and otherwise to
the stack's default. A deploy never asks where: that is a property of the
environment.

## Creating a stack

1. Open **Stacks** and click **+** (**New stack**). Type a **Name**, an
   **Environment** (`production` unless you change it), choose the **Machine**,
   and click **Create**. Its page opens.
2. Click **Upload compose** at the top right and pick its Compose file. That is
   the stack's first revision.

To add an environment to a stack you already have, click **+** again and pick
the stack's name in the list. The machine you choose for a new stack is also
its default, the one its next environments take.

The **Stacks** page has one row per environment, named `<stack>-<env>`, such as
`crm-production`. A row shows how many of its services run, the revision it runs
and how many it is behind, its first address, its machine and its last deploy.
Click anywhere on a row to open its page. Its menu deploys the newest revision,
or the same one again with **Redeploy**, uploads a Compose file, and deletes.

## Uploading a revision

A revision is a `compose.yml`, or a gzip or zstd tar bundle holding one with
the files it mounts. Upload it with **Upload compose**, at the top of an
environment's page or in its row's menu on the **Stacks** page. A revision belongs to the stack, so every environment of that
stack can deploy it.

Lore checks the file before storing anything, against every machine the stack
deploys to, so a file the server would refuse is refused at upload. Every
reason is listed at once:

- no `container_name`, no `build`, and no `privileged`, under `post_start` and
  `pre_stop` included;
- no key that reaches the server or another container: `use_api_socket`,
  `provider`, `external_links`, `devices`, `device_cgroup_rules`, `cap_add`,
  `security_opt`, `sysctls`, `cgroup_parent`, `gpus`, `runtime` and
  `annotations`, and no `devices` under `deploy.resources.reservations` either.
  A key Bay does not know is refused too, so a typo is; keys starting with `x-`
  are yours;
- no `logging` driver other than `json-file` and `local`;
- `network_mode`, `pid`, `ipc`, `userns_mode`, `uts` and `cgroup` with the
  [values Bay accepts](/bay/docs/guides-stacks#namespaces) only: not `host`, not
  `container:<name>`, and not the name of a network. `service:<name>` names one
  of the stack's own. No `container:` under `volumes_from` either;
- every plain service needs an `image`;
- no Docker socket;
- no bind mount, `env_file`, `label_file`, or `file:` under `secrets` or `configs`
  outside the bundle, and no variable in an `env_file` or `label_file` path;
- no bind mount, or `file:` under `secrets` or `configs`, inside another bind
  mount, such as `./data/conf` beside `./data`: mount one or the other;
- no `include`, and no `extends` from another file: a stack is one Compose
  file;
- no named volume with `driver_opts`, which could bind any host path;
- no network with a `driver` other than `bridge`, or with `driver_opts`;
- no named volume or network marked `external`, or with a `name` of its own;
- a plain service cannot depend on an app service.

A value that holds a variable (`network_mode: ${NET}`) is checked at deploy, on
the server, which knows what it becomes.

Click a revision on the **Deploys** tab to read its Compose file, compared with
the revision before it, or with any other you pick in the list above it.

## Deploying

On an environment's page, the button at the top right says what it will send:
**Deploy revision N** when a newer revision waits, **Redeploy** to send the
running one again. While a deploy runs, its step shows beside the button, on
every tab.

When the button is disabled, what is missing is named beside it, and links to
where to fix it: no machine, or a variable that is not set.

Lore checks everything before anything reaches the server, and refuses:

- an environment with no machine, or one no longer lent to the project;
- a machine that does not run apps;
- a revision that cannot run there, such as a TCP port the machine's
  [ingress](/lore/docs/project-hosts#ingress) cannot serve;
- a Compose file that uses a required variable this environment has not set,
  naming every one.

Then it queues the deploy for the server. The **Deploys** tab follows it. It
lists the environment's deploys, newest first, with what each changed, and the
revisions never deployed there, marked **Not deployed**. The deploy that runs
now reads **Live**. Click a failed one to read its error.

### Rolling back

A rollback deploys an earlier revision again, and it is the same operation as a
deploy: on the **Deploys** tab, open the one you want and click **Roll back**.
Lore asks first.

⚠️ **The Compose file goes back. Volumes and their data do not.**

### An app as a service of a stack

This part is optional: a stack of plain images needs none of it. A stack can
also run an app deployed through Lore as one of its services, beside the
database it uses. Deploying an app through Lore needs an app built with Alepha
(see [Deploying an app](/lore/docs/ship-deploying)).

Such an app names its stack in `alepha.config.ts`:

```ts
lore({ stack: "crm" });
```

`alepha deploy -e staging` then puts the app into `crm/staging`, creating the
instance if needed and making it a member. The stack and the environment must
already exist, so deploy the stack there once first.

Once an instance is a member, deploying it sends its stored build into its own
service, blue/green, against the revision the environment already runs. No
other service is touched and nothing of the Compose file is applied.

To run the app as several replicas, give its service `replicas` in the
Compose file, from 1 to 32:

```yaml
web:
  x-lore:
    app: crm-api
    routes: ["@"]
    replicas: 3
```

Replicas share only what lives outside them, so Lore refuses the deploy of an
app that keeps its data in SQLite with more than one replica: give the
environment a `DATABASE_URL` variable pointing to Postgres first.

An instance joins the environment of its own environment name:
`crm-api/staging` can join `crm/staging`, never `crm/production`. It belongs to
one environment at a time, and it takes its machine from that environment, not
from its own **Settings** tab.

### An image that is an app of the project

A service run from an image, with no build pushed to Lore, can still be an app
instance of the project: create the instance with the service's name and the
environment's name (`hub/production` for the service `hub` of
`crm/production`), and give it no machine or account. Lore then treats the
stack's deploy as that instance's deploy:

- the instance's **Deploy** history lists each deploy of the stack, as
  `crm@r12`, with the commit the service's image was built from, so an error
  linked to a finished quest reopens or resolves as it does on any other
  instance. Lore knows that commit for an image recorded with `lore artifacts
  push-image`; for any other image the deploy names no commit;
- what Lore writes for the instance itself, such as [persona
  sign-in](/lore/docs/plan-personas), reaches the server as variables of the
  stack, each named after the service: `TEST_ACCOUNTS_KEY_HUB` for `hub`. The
  Compose file passes them on to the service:

```yaml
services:
  hub:
    image: registry.example.test/crm/hub:1.4.0
    environment:
      TEST_ACCOUNTS_KEY: ${TEST_ACCOUNTS_KEY_HUB:-}
```

- a change to one of those settings deploys the stack environment's current
  revision again, a minute later.

A name is upper-cased, with anything but a letter or a digit as `_`: the
service `edge-api` gives `TEST_ACCOUNTS_KEY_EDGE_API`.

## The environment page

An environment's page names it at the top, with how many of its services run,
its revision, its machine and its last deploy. Click the name to switch to
another of the project's stacks, on the same tab. Each tab has its own address,
so it can be linked and stays open on a reload:

| Tab       | What it shows                                                                     |
| --------- | --------------------------------------------------------------------------------- |
| Services  | Its services: how each runs, where it answers, and whether its data is backed up. |
| Deploys   | Its deploys and the stack's revisions: errors, differences, and **Roll back**.    |
| Variables | Its variables, never their values.                                                |
| Settings  | Its base domain, the machine it deploys to, and deleting it.                      |

### A service

Click a service to open its panel beside the table. The panel has its own
address, so it can be linked. **Restart**, **Stop** and **Start** are at its
top, and it has up to three sections:

- **Details**: its memory, uptime and restarts, its image, its
  [addresses](#addresses), its volumes and whether a backup hook covers each,
  and the variables it reads. Click a variable to open it on the **Variables**
  tab.
- **Logs**: its last 200 lines, asked of the server when you open the section
  and again with **Refresh**. Type in **Filter lines** to keep the lines that
  hold a word. Reading them takes `deploy:manage`.
- **Backups**: for a service with a [backup
  hook](/bay/docs/guides-stacks#backups-and-volumes), its last dump, its restore
  tests, its policy, and the verbs to back up and restore.

Before the first deploy, the table lists the services of the newest revision,
as **Not deployed**. You can already add their domains.

A domain whose service left the Compose file, and a volume no service mounts,
are listed under the table.

⚠️ A stopped service stays stopped, across reboots too. The way back is
**Start**, or a deploy.

Logs are kept in Lore for 24 hours after the server has answered.

An app service running several replicas shows one chip per replica in its
panel, red while it is out of the pool; hovering a chip says how often that
replica restarted. Its logs mix every replica's lines, each prefixed `[#1]`,
`[#2]`, and the buttons above them read one replica's.

## Variables

Variables fill the `${VAR}` of the Compose file. They are per environment and
write-only: on the **Variables** tab, click **Add variable**, give a **Name**
and a **Value**, or tick **Generate a random value**, then **Save**. Click a
variable to replace or remove it, and to see which services read it. A new
value takes effect at the next deploy.

**Import .env** sets many at once: paste the file or drop it on the field. The
preview says which names are new and which are replaced. Either every line is
saved or none is, and a name keeps its case, since `${db_password}` and
`${DB_PASSWORD}` are two variables.

A value is never shown again, to anybody. Lore keeps it sealed, opens it only
for a deploy, and shows the name and at most a four-character prefix of a long
value. A generated value shows no prefix.

When the newest revision needs a variable the environment lacks, it comes first
in the list, marked **Required by revision N**, and a deploy is refused until it
is set.

An environment holds up to 200 variables, each up to 5,000 characters. Bay
refuses a deploy with a variable named `COMPOSE_*`, which would configure
Compose itself.

## Addresses

A Compose file carries route labels, never full domains, so that production
and staging can use different ones. Labels resolve against the environment's
**Base domain**, set on its **Settings** tab (left empty, the machine's
default is used). How labels and base domains work is Bay's, see
[Routes and domains](/bay/docs/guides-stacks#routes-and-domains).

To serve a full domain on top, open the service on the **Services** tab, type
the domain under **Addresses**, and click **Add**. It reads **Pending** until
the next deploy. A domain you added can be removed there; one that comes from
the Compose file cannot.

### A test hostname, with no DNS

A server bought for an hour has an IP and no domain. From the command line,
`--test-hostname <service>` on `lore stack deploy` serves that service on a
name derived from the machine's public IP, before the deploy runs:

```bash
lore stack deploy -e staging --test-hostname web
```

```text
Routing https://staging-crm.203-0-113-10.sslip.io/ to web.
```

The name is `<env>-<stack>.<ip-with-dashes>.sslip.io`. sslip.io answers any
such name with the IP it contains, so it points at the server at once, and Bay
gets a real certificate for it as for any route. Nothing is created in
anyone's DNS, so nothing needs cleaning: the route goes with the environment.
The IP is the one Lore saw when the machine connected, so it must have
connected once. The machine's **Overview** tab and `lore machine get` show it.

## Private registries

An image from a private registry needs a credential, stored per project and
pulled by the server for the deploy. It is stored from the command line:

```bash
lore registry add ghcr.io --username bot --password-stdin
```

See [The lore CLI](/lore/docs/reference-cli#container-registries).

## Removing

**Delete**, in a row's menu on the **Stacks** page or on the environment's
**Settings** tab, forgets that environment in Lore, with its domains and variables. When it was the stack's last environment,
the stack goes too, with its revisions. Lore asks first and says which. Member
apps stay, as ordinary instances.

⚠️ **Nothing on the machine is touched**: what runs keeps running. To take the
environment off the server as well, use `lore stack destroy`, below.

## From the command line

From a project directory, `lore stack` covers the same ground:

```bash
lore stack create --machine my-vps --file compose.yml
lore stack deploy -e staging                 # upload ./compose.yml, then deploy
lore stack deploy -e staging --file deploy/compose.yml
lore stack deploy -e staging --revision 4    # a revision already uploaded
lore stack deploy -e staging --dry-run       # say what would happen
lore stack rollback -e production --to 2
lore stack logs web -e production --lines 1000
lore stack logs web -e production --replica 2   # one replica's lines
lore stack route add web --domain app.example.com -e production
```

- The stack's name defaults to the project's slug. `lore stack deploy` uploads
  the Compose file beside the command as a new revision first, and creates the
  environment on its first deploy, on the stack's default machine unless
  `--machine` names another. `-e` defaults to `production`.
- `lore stack logs` takes up to 2,000 lines, as does the `stack_logs` tool.
  `--grep` keeps the lines matching a regular expression and `--since-seconds` the
  lines of the last so many seconds (`grep` and `sinceSeconds` in the tool),
  which makes the tail of a busy service worth reading. The expression is written
  in RE2's syntax, with `(?i)` to ignore case, and without backreferences,
  lookaround or named groups: what is not supported is refused with its name. An answer is kept to
  1 MiB: past it the oldest lines are dropped, and the command says how many.
  A line longer than 2,000 characters is cut, ending in `…`.

Variables are set with `lore stack secrets`:

```bash
lore stack secrets set DATABASE_URL=postgres://... -e production
lore stack secrets set APP_SECRET --generate -e production
lore stack secrets list -e production
```

`--generate` makes a random hex value on the server, 64 characters unless
`--length` says otherwise (16 to 256), so it never passes through a terminal.
`-e` is required on these commands: a variable set on the wrong environment is
a production secret in staging.

Removing goes further than the page does:

- `lore stack destroy --env <env>` asks the server to remove the environment
  first, keeping its volumes, variables and registry credentials, then forgets
  it in Lore. When Lore cannot ask the machine, such as one no longer lent, it
  forgets the environment all the same.
- `--purge` asks the machine for nothing, since Lore never deletes data on a
  server: it forgets the environment. Delete the volumes there with
  `bay stacks destroy <stack>/<env> --purge`.
- `lore stack delete <name>` deletes a stack with no environment left (`--yes`
  skips the prompt). While one remains, Lore refuses and names each with the
  `lore stack destroy` that forgets it, so nothing still running on a server
  is forgotten by accident.

The full list is in [The lore CLI](/lore/docs/reference-cli#stacks).

## From an agent

| Tool             | What it does                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `stack_list`     | Every stack, with its environments, routes, member apps and the revision each runs.                                          |
| `stack_get`      | One stack: each environment's services and newest deploys. Never a variable's value.                                         |
| `stack_deploy`   | Deploy a revision to an environment, the newest by default. With `app`, deploy one app service alone from a stored build.    |
| `stack_rollback` | Deploy an earlier revision again.                                                                                            |
| `stack_logs`     | Two calls: with `service` it asks for the tail and answers a `request`; with that `request` it answers the lines when ready. |

No `stack_*` tool takes a machine. Creating a stack, uploading a revision and
setting variables and routes have no tool: those are for the page and the
command line. See [MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Machines](/lore/docs/project-hosts): the servers a stack deploys to.
- [Stacks](/bay/docs/guides-stacks) in the Bay documentation: the Compose
  file, `x-lore` fields, backups and volumes.
- [Deploying an app](/lore/docs/ship-deploying): an app on its own, without a
  stack.
