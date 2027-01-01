# CI pipelines

Projects hosted on Lore Git can run continuous integration directly on their
attached Bay machines: no external CI service, no webhook glue, and no pipeline
YAML stored inside git branches that a job could tamper with.

CI is available whenever the **Build** capability is enabled in **Settings ▸
General ▸ Capabilities**, the project has a Lore Git repository (see
[Repositories](/lore/docs/build-repositories)), and at least one online Bay
machine is attached to the project with runners enabled (see
[Machines](/lore/docs/project-hosts)).

For the whole flow of a project on Lore (checks, builds, deploys and
releases), start from [A project on Lore, end to end](/lore/docs/build-end-to-end).

## The project's checks

Lore reads how a project installs and verifies its code from the files at the
root of its repository. With a lockfile and a `verify` script there is nothing
to configure:

```json
{
  "name": "acme",
  "scripts": { "verify": "alepha verify" }
}
```

- **The install** comes from the lockfile:

  | Lockfile                | Install                                                       |
  | ----------------------- | ------------------------------------------------------------- |
  | `bun.lock`, `bun.lockb` | `bun install --frozen-lockfile`                               |
  | `yarn.lock`             | `yarn install --immutable`, or `--frozen-lockfile` for Yarn 1 |
  | `pnpm-lock.yaml`        | `pnpm install --frozen-lockfile`                              |
  | `package-lock.json`     | `npm ci`                                                      |

  With several lockfiles, `packageManager` in `package.json` says which one
  counts.

- **The check** is the `verify` script of `package.json`, run with that
  package manager: `bun run verify`, `yarn run verify`.

A run's page names the file each command came from: `setup (bun.lock)`,
`verify (package.json)`.

### `lore.json`

`lore.json`, at the root too, is for what the files do not say. Each key is
optional and wins over the detection:

```json
{
  "setup": "yarn install --immutable",
  "verify": "yarn alepha verify",
  "cache": ["node_modules", ".yarn/cache"]
}
```

- **`setup`** installs what the code needs. Every agent job with a checkout
  runs it before the agent starts, except a chat session that only reads, which
  installs nothing: a job that changes code, in its worktree every time; a job
  that reads, once per commit, before the checkout is made read-only. A failing
  setup fails the job, with its output in the job's log, except when a chat
  session that changes code resumes the worktree it left: the failure is logged
  and the session carries on.
- **`verify`** is the project's check. With one, Lore runs **Verify**, a
  built-in check with no pipeline to define: `setup`, then `verify`, with a
  2-hour limit, its status named `verify` on the commit. It can also be
  several jobs, see [Several jobs](#several-jobs).
- **`cache`** lists workspace folders Verify keeps between runs, as a
  pipeline job's `cache`.

`false` turns a detection off: with `"verify": false`, Lore runs no Verify and
the default branch is not protected, whatever `package.json` has.

Lore reads `lore.json`, and whether there is a `verify` script, from the
default branch only, never from the branch being checked, so a change cannot
drop the check: a new `verify` takes effect once it is on the default branch.
What the command runs (the script, and what it calls) is the branch's own, as
in any CI, and so is the lockfile, so a branch that changes package manager is
installed with the new one.

### Several jobs

A check too long for one job is split into named ones, which run in parallel:

```json
{
  "setup": "yarn install --immutable",
  "verify": {
    "checks": "yarn lint && yarn typecheck",
    "test": { "run": "yarn test", "timeoutMinutes": 60 },
    "e2e": {
      "run": "yarn e2e",
      "needs": ["checks"],
      "timeoutMinutes": 40
    }
  }
}
```

A job is a command, or an object:

| Key              | What it is                                                     |
| ---------------- | -------------------------------------------------------------- |
| `run`            | The command. Required.                                         |
| `needs`          | The jobs that must pass before this one starts                 |
| `timeoutMinutes` | Its time limit, from 1 to 720 minutes. 30 when it is not given |

- Each job has its own checkout, and runs `setup` first.
- They start together when the machines have room: each takes a slot of the
  [write lane](#multi-machine-pools-and-the-write-lane), or all share the slot
  of the job that asked for the check.
- Jobs running side by side do not share a cached `node_modules`: the first one
  takes it, and the others install theirs.
- The commit still has one status, `verify`. It passes once every job passed,
  and fails as soon as one does not. A rerun of the failed jobs alone is enough
  to turn it green.
- Up to 20 jobs, named with letters, digits, `-` and `_`.

Jobs Lore cannot run as they are written (a job with no command, a `needs` that
names no job, two jobs waiting for each other) make Verify fail, with the reason
in its log, so a mistake never leaves the default branch unprotected. Since
`lore.json` is read from the default branch, the owner corrects it there with
`git push -o lore.skip-verify`.

### When Verify runs

- On every push to `lore/land`, the branch where Lore's landing job stacks the
  work waiting to land (see
  [How work lands](/lore/docs/agents-jobs#how-work-lands)).
- With a `verify` command, the name `verify` is the built-in check's: a
  pipeline of that slug (the former **Alepha verify** preset made one) no
  longer answers to it.
- On any other branch, on demand only: a job runs it on its own branch with
  `ci_run` (pipeline `verify`), and a member starts it with
  `lore ci dispatch verify --ref <branch>`. A push to a work branch runs
  nothing by itself.

Verify shows in the project's runs like any pipeline's, with its live log.
The `verify` status is Lore's own: nobody sets it by hand.

### The default branch is protected

With a `verify` command, in `lore.json` or detected, Lore refuses a push that
moves the default branch to a commit with no passing `verify` status. The landing job's
fast-forward passes, since it pushes the very commit Verify passed on
`lore/land`; a push of anything else is refused, with a message naming the
status. Creating the default branch in an empty repository is not refused,
so a first `lore code import` passes.

An owner may push past it in an emergency with
`git push -o lore.skip-verify`, and an owner's `lore code import` moves an
existing default branch the same way; Lore writes both to the audit log. The
option changes nothing for anybody else.

## Agent jobs and their prompts

Lore's own prompts name the project's `verify` command when it has
one, the commands of its jobs one after the other when it has several; without
it, they leave the check to the repository's agent
instructions.

## Defining pipelines

Open **Settings ▸ Pipelines** (`/<project>/settings/pipelines`) to define and
manage CI pipelines for the project's repository.

Pipelines are stored in Lore's database rather than in the repository tree, so
only administrators (`code:admin`) can create, edit, enable, disable, or delete
them. An autonomous coding job cannot alter the
verification steps or exfiltrate secrets by editing a workflow file.

Pipelines are for custom steps; the project's check is Verify, above. The list
shows each pipeline's triggers, its last run with its status and duration, and
whether it is enabled; the run's number opens it. It searches by name, slug or
job, filters by trigger and by state, and sorts. **Run** is a button on the row
of a pipeline you can run by hand: an enabled one with a **Manual** trigger. The
row's menu edits, enables, disables or deletes the pipeline; select several to
enable, disable or delete them together.

**+** (**New pipeline**) opens a page to create one from scratch or from a built-in
preset (`/<project>/settings/pipelines/new`), and a pipeline's name opens the same
page to edit it (`/<project>/settings/pipelines/edit/<slug>`). A pipeline's slug is
set when it is created, and creating it leads to its own page.

The page lists the pipeline on one side: its triggers, then each job with its
steps in order. Pick one to edit it on the other side, or to move, duplicate or
delete it. A step shows its whole script with line numbers. **Save** and **Run**
stay at the top of the page; **Run** waits until the changes are saved, a save
that is refused opens the item to correct, and leaving with unsaved changes asks
first. On a phone, the page shows the list or the item you picked. Each pipeline
defines:

- **Triggers**:
  - **Pull request**: lets a job run this pipeline on its own pushed branch with
    `ci_run` (a work job on its branch, or the landing job on `lore/land`). It
    takes no filter: the job asked for the check, so it runs. A run of the same
    commit that is running or green is reused instead of starting another, and
    so is a queued one no other job started.
  - **Push**: runs on branch pushes (the landing job's fast-forward of the
    default branch included), with optional `branches` and `paths` globs.
  - **Tag**: runs on matching git tag pushes (for example `v*`).
  - **Schedule**: runs on the default branch at the times of a cron expression of
    five fields (minute, hour, day, month, weekday), read in UTC: `0 3 * * *` is
    every night at 3. It gets what a push to the default branch gets, protected
    secrets included. Each time starts one run; if Lore was down at that time, the
    run starts once when Lore is back. **Skip without a new commit**
    (`skipUnchanged`) starts nothing while the default branch is still on the
    commit of the last scheduled run.
  - **Manual**: lets members with `ci:run` start a run on any branch or
    tag with optional typed inputs (`string`, `boolean`, or `choice`), added
    under **Manual run inputs** and read by a step as `LORE_INPUT_<NAME>`.
- **Jobs (DAG)**: one or more named jobs with optional `needs` dependencies,
  `timeoutMinutes`, workspace `cache` paths, Docker `services`, `env` variables,
  referenced `secrets`, and ordered shell `steps` (`name`, `run`, optional
  `workingDirectory`, `timeoutMinutes` and `env`). A job can also say
  [which machine it needs](#the-machine-a-job-needs). Variables are written one
  `NAME=value` per line; a value with a line break is written between double
  quotes, with `\n` for the break.

## Multi-machine pools and the write lane

Lore CI shares each Bay machine's existing `write` lane with coding jobs:

- **Standalone runs** (triggered by pushes, tags, schedules, or manual dispatches) wait in Lore's scheduler until an online attached machine has a
  free `write` slot. A job goes to the least busy machine set to **Auto** with
  a free `write` slot, else to one set to **Spare**. One set to **By name**
  takes only the jobs that [name it](#the-machine-a-job-needs) (see
  [New runs](/lore/docs/project-hosts#new-runs)); a job that names no machine
  and finds only By name ones waits and says so. The count is taken
  again after each job, so parallel DAG jobs spread across the machines. There
  is no default CI machine. A standalone job still waiting for its machine
  moves to another one with `lore job move <id> --machine <slug>`, and its run then names
  that machine. A
  machine whose Bay is older than 1.3.0 cannot run CI, and is refused.
- **Child CI runs** (`ci_run`): when an autonomous coding or landing job holds a
  machine's `write` slot on a single-runner setup, it can invoke `ci_run` for an
  enabled `pull_request` pipeline on its own pushed non-default branch. Lore
  dispatches (or promotes an existing queued run) onto the parent job's machine
  inside its `write` slot with zero deadlock, and cancels any active child CI
  jobs automatically if the parent exits.

### The machine a job needs

By default a job goes to any Auto or Spare machine with a free slot. Two settings of a
job, in the pipeline's page or in its JSON, narrow that:

- **Machine** (`machine`): the slug of one machine. The job runs there and nowhere
  else, whatever the machine's New runs, and waits while that machine is busy,
  offline or upgrading.
- **Uses Docker** (`docker: true`): the job goes only to a machine whose jobs can
  use Docker, which is **Docker access** in the machine's Settings. Turn it on for
  a job whose steps run `docker`.

```json
{
  "jobs": {
    "image": {
      "docker": true,
      "steps": [{ "name": "Build", "run": "docker build -t acme ." }]
    },
    "deploy": {
      "needs": ["image"],
      "machine": "builder",
      "steps": [{ "name": "Deploy", "run": "./deploy.sh" }]
    }
  }
}
```

A job with `services` needs neither: Bay starts them itself, so any machine that
has Docker can run it, whatever its **Docker access**. Lore keeps it off a machine
that reports no Docker.

A machine reports what it has, and one whose Bay is too old to say gets no job with
`docker: true` until it is upgraded. It still gets jobs with `services`, as before.

The run's page says what a waiting job waits for, at the top until a job starts
and on the job after that: `Waits for its machine: builder (busy, 1/1 write).` So
does `lore ci run <id>`. A job naming a
machine the project does not have waits until it is attached, or until the run is
cancelled. When a borrowed machine has the slug of one of the project's own, the slug
means the project's own.

A child run stays on the machine of the job that started it. `ci_run` is refused
when a job of the pipeline cannot run there.

### A job that runs alone

A job that measures something, such as how long a build takes, says nothing
useful beside other builds. Turn on **Exclusive** on it, or write
`exclusive: true`, and name its **Machine**:

```json
{
  "jobs": {
    "measure": {
      "machine": "builder",
      "exclusive": true,
      "timeoutMinutes": 180,
      "steps": [{ "name": "Measure", "run": "yarn alepha verify" }]
    }
  }
}
```

It takes every `write` slot of that machine:

1. While it waits, no new job that changes code starts there: no CI job and no
   agent job, from any project the machine serves. Those already running finish,
   with the child runs they start.
2. Once none runs, it starts, as the only one.
3. When it ends, the write slots open again.

Read-only jobs and chats start and run as usual all along. An agent job that
names no machine goes to another free one.

- **Several at once** run one by one, the oldest first whatever the project, and
  the slots open again after the last one.
- **Two hours at most.** When the jobs already there still run after 2 hours, every
  exclusive job waiting for that machine ends **Timed out** with that reason, and
  the slots open again. The time the machine is offline or upgrading does not
  count.
- **Who holds the machine** is said on everything that waits: a job held back names
  the exclusive job and its project, on its page, in `lore job get <id>` and in
  `lore ci run <id>`.
- **Not in a child run.** `ci_run` refuses a pipeline with an exclusive job: it would
  wait for the job that started it.
- The machine's Bay must be recent enough. An older one never gets the job, which
  waits and says so.

The `exclusive` option of a `$command` is another thing: one run of a command at a
time on a machine.

## Branch checks

Every job in a branch's CI run writes its own commit status row onto the head
commit (`<Pipeline> / <Job>`), linking directly to the in-app run and job log
page (`/<project>/settings/pipelines/runs/<runId>?job=<jobId>`).

- For **Verify**, child runs (`ci_run`) and reruns, a job's check is pending
  from the moment the run is created until the job ends. Any other run writes
  each check as its job ends.
- Once every job succeeds, the checks turn green: on `lore/land`, the landing
  job then fast-forwards the default branch (see
  [How work lands](/lore/docs/agents-jobs#how-work-lands)).
- When all pipelines are skipped by `paths` filters, no status rows are
  written, so checks remain `none` and nothing is blocked.
- A run started by a push to the default branch that fails or times out emits
  the project's `workflow_run.failed` event, so notifications and incident
  automations fire. So does a rerun of such a run. A run started by a
  schedule, with **Run** or with `lore ci dispatch` emits nothing.

## Live step logs, cancel, and rerun

**Settings ▸ Pipelines ▸ Runs** (`/<project>/settings/pipelines/runs`) lists every
run, newest first, page by page. Search by run number, branch or tag, commit, or
pipeline name, and filter by pipeline, exact ref, event or status. The rail on the
left sets the usual filters in one click: active runs, failed ones, those of the
default branch and those started by hand. A filter can be set from the address
(`?status=failed&ref=main`), to bookmark or share a view.

Open any run (`/<project>/settings/pipelines/runs/<runId>`) to inspect its DAG jobs,
the runner machine each job ran on, and its live step logs:

- Each step is framed as a collapsible section showing its status and
  duration; failing and running steps expand automatically.
- While a run is queued or running, logs and job statuses refresh automatically
  while the tab is visible.
- Members with `ci:run` can **Cancel** an in-progress run, **Rerun** every job
  fresh, or **Rerun failed jobs** (creating a new run that preserves previously
  succeeded jobs intact and re-executes only failed, timed-out, cancelled, or
  skipped jobs). Cancelling a run that already ended changes nothing, and a
  job that ends while its run is being cancelled keeps its own result.

## Encrypted CI secrets

Open **Settings ▸ Pipelines ▸ Options** (or use `lore ci secret set <NAME>` from
a terminal) to manage project-level encrypted CI secrets (`ci:secrets`): **Add
secret** adds one, **Replace** gives one a new value.

- Secret values are encrypted at rest with a dedicated purpose key, write-only,
  and never returned over HTTP, MCP, or chat.
- By default, secrets are marked **Protected** and are
  injected only into standalone default-branch pushes, tags, scheduled runs, and
  protected manual dispatches, never into branch checks or child agent runs.
- Secrets are injected into Bay only when the machine pulls the job spec, never
  persisted in job inputs, and scrubbed from every stdout and stderr log chunk
  before logs leave the runner.

## A job's environment

Every step sees `LORE_CI=1`, `LORE_PROJECT`, `LORE_REPO`, `LORE_PIPELINE`,
`LORE_RUN_ID`, `LORE_RUN_NUMBER`, `LORE_CI_JOB` (the job's name in the
pipeline), `LORE_EVENT`, `LORE_REF`, `LORE_SHA`, and
`LORE_INPUT_<NAME>` for each dispatch input. `LORE_JOB_KEY`
is the former name of `LORE_CI_JOB`, still set for one release: read
`LORE_CI_JOB`.

Alepha reads `LORE_CI` too, with nothing to configure: `alepha test` uses at most
4 workers and runs a failing test again twice, and `alepha verify` fails when
lint rewrote a file that was pushed unformatted.

### In CI: the `lore` command line

A **protected run** (a push to the default branch, a tag, a scheduled run, or
a manual dispatch on that branch or a tag) gets `LORE_URL` and `LORE_API_KEY` automatically, so
`lore artifacts push`, `lore releases ...`, `lore quality push`,
`lore build push` and `lore stack deploy` work in its steps with **no `LORE_API_KEY` secret to configure**. The key is made when the
machine pulls the job, revoked when the job ends, and scrubbed from the log
like a secret. It belongs to the member who pushed or started the run (the
project owner when nobody did) and is held to this project: a request for
another project, or one that names no project (the account, API keys, other
projects' lists), is refused, and so is git. It may read the project, its
quests, apps and stacks, push and read artifacts, manage releases, push quality
and build reports and deploy, within that member's rank; it never edits pipelines or CI
secrets. It sees a plain app variable's value, as anyone who can open the app
does, and never the value of a secret or of a stack's variable.

The same run's git token may create tags, and nothing else: see
[Repositories](/lore/docs/build-repositories#in-ci) for pushing a release tag
with `LORE_GIT_TOKEN`.

Branch checks, `lore/land` and child runs get neither: a pipeline step there
that needs Lore's API uses an encrypted CI secret. A `LORE_API_KEY` or
`LORE_GIT_TOKEN` secret a job declares replaces the one Lore provides.

## The checkout

Each job checks the commit out in a folder of its own, named after the
project's repository: `acme` for the project `acme`. The name is the one the
repository was created with, and renaming the project does not change it. A tool
that reads the folder's name gets the same one at every run.

`alepha build` takes the app's name from `meta.name` in `alepha.config.ts`, else
from `name` in `package.json`, and reads the folder's only when neither is set.
That name prefixes the session cookie, the cache keys and stored files when no
`APP_NAME` is set where the app runs (see
[Deploying](/lore/docs/ship-deploying#three-you-do-not-have-to-set)).

⚠️ An app with neither has to keep the name it had when its builds move to Lore.
Built until now in a folder `web`, it becomes `acme` when the project is `acme`:
users are signed out, and the app looks for its files under another prefix. When
the two differ and no `APP_NAME` is set where the app runs, set
`meta: { name: "web" }` in `alepha.config.ts` before the first build. An app last
built before 1.6.0 took its folder's name even with a `name` in `package.json`:
see [the app's name](/docs/guides-core-alepha-instance) before you upgrade it.

## Caches and Docker services

- **Caches**: relative workspace paths listed in `cache` are kept on the Bay
  host, per repository (`.ci-cache/<repo>/<hash>`), so package installations and
  build caches are reused across runs. A folder such as `.yarn/cache` or `.cache`
  is symlinked into each ephemeral CI checkout, and shared by the jobs that run
  at the same time. A `node_modules` is a real folder of the checkout, moved in
  from the cache and moved back once the job passed: one job holds it at a time,
  so a job that starts meanwhile, or after a failed one, installs from scratch.
  Keep the install step, which completes whatever the cache lacks. In a project
  with workspaces, `node_modules` names the root's folder only; list a
  workspace's own (`packages/web/node_modules`) to keep it too.
- **Services**: Docker sidecar containers declared under `services` (for example
  Postgres or Redis) are started on loopback with ephemeral host ports before
  steps begin, exposed to steps via `SERVICES_<NAME>_HOST` and
  `SERVICES_<NAME>_PORT_<PORT>`, waited on until healthy or accepting TCP
  connections, and torn down unconditionally when the job finishes.
- **Docker in the steps**: a step that runs `docker` itself, to build or start an
  image, needs **Docker access** turned on in the machine's Settings. It applies
  to every job of the machine, AI jobs included, and lets them become root there.
  With **Uses Docker** on, the job goes only to such a machine: see
  [The machine a job needs](#the-machine-a-job-needs).

## From the command line

Use the `lore ci` commands from a shell:

- `lore ci pipelines` — list configured pipelines
- `lore ci runs` — list recent runs (`--pipeline`, `--ref`, `--event`, `--status`)
- `lore ci run <id>` — inspect one run, its DAG jobs, and step summaries
- `lore ci logs <jobId>` — read job logs (`--step`, `--tail`)
- `lore ci dispatch <pipeline> [--wait]` — start a manual dispatch run
- `lore ci cancel <id>` / `lore ci rerun <id> [--failed]` — cancel or rerun
- `lore ci pipeline create|update|delete` — manage pipelines (`code:admin`)
- `lore ci secret set|list|delete` — manage encrypted CI secrets (`ci:secrets`)
- `lore machine runs <machine> auto|spare|named` — which machines CI jobs go to
  (`machine:update`); `lore machine list` shows each machine's New runs

## From an agent

Connected agents can inspect pipelines, runs, and logs with `ci_pipeline_list`,
`ci_run_list`, `ci_run_get`, and `ci_job_logs`, and members in chat can run
`ci_dispatch`, `ci_cancel`, and `ci_rerun`. Autonomous coding and landing jobs
use `ci_run` to spawn or promote a child CI run inside their own `write` slot.
`ci_pipeline_create` and `ci_pipeline_update` write a pipeline, its schedule
included, for an administrator (`code:admin`) whose agent connects with an API
key: a connection approved in the browser does not hold that permission. They are
refused to an agent job and to a bot in a chat, since a pipeline's script
receives the protected secrets; deleting one stays in the settings and the
command line. `machine_runs` sets which machines CI jobs go to, and `machine_list`
shows each machine's `newRuns`. A
prompt that names a pipeline lets its runs start that one with `ci_dispatch`: see
[Starting a CI pipeline](/lore/docs/agents-prompts#starting-a-ci-pipeline).
