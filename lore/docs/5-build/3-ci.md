# CI pipelines

Projects hosted on Lore Git can run continuous integration directly on their
attached Bay machines: no external CI service, no webhook glue, and no pipeline
YAML stored inside git branches that a pull request could tamper with.

CI is available whenever the **Build** capability is enabled in **Settings ▸
General ▸ Capabilities**, the project has a Lore Git repository (see
[Repositories](/lore/docs/build-repositories)), and at least one online Bay
machine is attached to the project with runners enabled (see
[Machines](/lore/docs/project-hosts)).

## Defining pipelines

Open **Settings ▸ Pipelines** (`/<project>/settings/pipelines`) to define and
manage CI pipelines for the project's repository.

Pipelines are stored in Lore's database rather than in the repository tree, so
only administrators (`code:admin`) can create, edit, enable, disable, or delete
them. An untrusted pull request or autonomous coding job cannot alter the
verification steps or exfiltrate secrets by editing a workflow file.

Click **New pipeline** to create a pipeline from scratch or start from a built-in
preset. Each pipeline defines:

- **Triggers**:
  - **Pull request**: runs when a pull request is opened, reopened, or receives
    new commits, with optional target `branches` and changed-file `paths` globs.
    Older in-progress runs for the same branch and pipeline are superseded
    automatically when a newer commit is pushed.
  - **Push**: runs on branch pushes (and automatically when a pull request is
    merged into its base branch), with optional `branches` and `paths` globs.
  - **Tag**: runs on matching git tag pushes (for example `v*`).
  - **Manual dispatch**: lets members with `ci:run` start a run on any branch or
    tag with optional typed inputs (`string`, `boolean`, or `choice`).
- **Jobs (DAG)**: one or more named jobs with optional `needs` dependencies,
  `timeoutMinutes`, workspace `cache` paths, Docker `services`, `env` variables,
  referenced `secrets`, and ordered shell `steps` (`name`, `run`, optional
  `workingDirectory`).

## Multi-machine pools and the write lane

Lore CI shares each Bay machine's existing `write` lane with coding jobs:

- **Standalone runs** (triggered by pull requests, pushes, tags, or manual
  dispatches) wait in Lore's scheduler until an online attached machine has a
  free `write` slot. Lore prefers the **Default CI machine** configured in
  **Settings ▸ General ▸ CI** (falling back to the project's default machine and
  then the oldest attached runner) and fans out parallel DAG jobs across other
  attached machines automatically.
- **Child CI runs** (`ci_run`): when an autonomous coding or landing job holds a
  machine's `write` slot on a single-runner setup, it can invoke `ci_run` for an
  enabled `pull_request` pipeline on its own pushed non-default branch. Lore
  dispatches (or promotes an existing queued run) onto the parent job's machine
  inside its `write` slot with zero deadlock, and cancels any active child CI
  jobs automatically if the parent exits.

## Pull request checks and Lander gating

Every job in a pull request CI run writes its own commit status row onto the
head commit (`<Pipeline> / <Job>`), linking directly to the in-app run and job
log page (`/<project>/settings/pipelines/runs/<runId>?job=<jobId>`).

- While any job is queued or running, the pull request shows pending checks.
- Once every job succeeds, the pull request checks turn green and Lore's lander
  can merge it automatically.
- When all pipelines on a pull request are skipped by `paths` filters, no status
  rows are written so checks remain `none` and the pull request is not blocked.
- Clicking a check link on the pull request rail opens the collapsible step logs
  inside Lore without leaving the app.
- Failed or timed-out runs on the default branch emit the project's
  `workflow_run.failed` event so notifications and incident automations fire.

## Live step logs, cancel, and rerun

Open any run (`/<project>/settings/pipelines/runs/<runId>`) to inspect its DAG jobs,
the runner machine each job ran on, and its live step logs:

- Each step is framed as a collapsible section showing its exit code and
  duration; failing and running steps expand automatically.
- While a run is queued or running, logs and job statuses refresh automatically
  while the tab is visible.
- Members with `ci:run` can **Cancel** an in-progress run, **Rerun** every job
  fresh, or **Rerun failed jobs** (creating a new run that preserves previously
  succeeded jobs intact and re-executes only failed, timed-out, cancelled, or
  skipped jobs).

## Encrypted CI secrets

Open **Settings ▸ General ▸ CI** (or use `lore ci secret set <NAME>` from a
terminal) to manage project-level encrypted CI secrets (`ci:secrets`).

- Secret values are encrypted at rest with a dedicated purpose key, write-only,
  and never returned over HTTP, MCP, or chat.
- By default, secrets are marked **Protected branches & tags only** and are
  injected only into standalone default-branch pushes, tags, and protected
  manual dispatches — never into pull requests or child agent runs.
- Secrets are injected into Bay only when the machine pulls the job spec, never
  persisted in job inputs, and scrubbed from every stdout and stderr log chunk
  before logs leave the runner.

## Caches and Docker services

- **Caches**: relative workspace paths listed in `cache` (such as
  `node_modules` or `.cache`) are symlinked into each ephemeral CI worktree from
  a repository-scoped cache directory on the Bay host (`.ci-cache/<repo>/<hash>`)
  so package installations and build caches are reused across runs.
- **Services**: Docker sidecar containers declared under `services` (for example
  Postgres or Redis) are started on loopback with ephemeral host ports before
  steps begin, exposed to steps via `SERVICES_<NAME>_HOST` and
  `SERVICES_<NAME>_PORT_<PORT>`, waited on until healthy or accepting TCP
  connections, and torn down unconditionally when the job finishes.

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

## From an agent

Connected agents can inspect pipelines, runs, and logs with `ci_pipeline_list`,
`ci_run_list`, `ci_run_get`, and `ci_job_logs`, and members in chat can run
`ci_dispatch`, `ci_cancel`, and `ci_rerun`. Autonomous coding and landing jobs
use `ci_run` to spawn or promote a child CI run inside their own `write` slot.
