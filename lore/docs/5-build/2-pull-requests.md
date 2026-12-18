# Pull requests

Projects hosted on Lore Git have native pull requests directly inside the
in-app code browser: no external git forge, no webhook lag, and full
integration with quests, epics, requirements, agent jobs, and Lore's lander.

Pull requests are available whenever the **Build** capability is enabled in
**Settings ▸ General ▸ Capabilities** and the project has a Lore Git repository
(see [Repositories](/lore/docs/build-repositories)). Members with `code:read`
can view pull requests, diffs, comments, reviews, and statuses; members with
`code:write` (the default Member rank) can open, edit, review, comment on, and
merge pull requests.

## Opening a pull request

Open **Code** in the sidebar and choose the **Pull requests** tab on your
repository (`/<project>/code/<repo>/pulls`).

- Click **New pull request** to open the creation sheet, pick a **Head branch**
  and **Base branch**, enter a title and optional Markdown description, and
  toggle **Create as draft** when the branch is still in progress.
- From **Branches ▸ Compare** (`/compare/<base>...<head>`), click **New pull
  request** to open the sheet with both branches pre-filled.

Every pull request gets a per-repository sequential number (`#1`, `#2`, …) and
a server-managed ref `refs/pull/<number>/head` that stays up to date on every
push to the head branch. Client pushes directly to `refs/pull/*` are refused.

Naming `#Q123` or `#E4` in the pull request title or commits links the pull
request to those quests and epics automatically, and links on quests and epics
navigate directly inside Lore without opening a new tab.

## Reviewing and inline diff comments

Each pull request page (`/<project>/code/<repo>/pulls/<number>`) has three tabs
alongside an agent-native sidebar rail:

- **Overview**: the Markdown description, a unified chronological timeline of
  general comments, review verdicts, and outdated inline threads, a comment
  composer, and a **Submit review** card (**Approve**, **Request changes**, or
  **Comment**). Authors cannot approve or request changes on their own pull
  requests, though **Comment** reviews remain allowed.
- **Commits**: every commit between the merge base and head, with clickable
  quest pills.
- **Files changed**: the unified diff. Hover any line (including expanded
  context lines) and click **`+`** to post a line-anchored inline comment.
  Readers can reply directly in-thread and toggle **Resolve** / **Unresolve**
  on the root comment. When new commits push to the head branch, inline
  comments anchored to older commits stay visible and are badged **Outdated**.

## Commit checks and statuses

External CI runners or local scripts can report commit statuses for any pushed
commit sha using `lore code status`:

```bash
lore code status <sha> --context ci/verify --state passing --description "All checks green"
```

Statuses roll up onto the pull request as **Passing**, **Failing**, or
**Pending** (or **No checks** when no status has been reported for the current
head commit).

## Merging and Lore's lander

From a pull request's header, click **Merge** to choose between:

- **Fast-forward**: advances the target branch without rewriting commits when
  the head branch is up to date with base.
- **Squash and merge**: combines the branch into a single commit on the target
  branch with an editable title and body, detecting merge conflicts cleanly.

You can also opt to delete the head branch after merge. When checks are pending
or failing, the dialog displays a warning before asking for confirmation.

### Automatic landing

In **Settings ▸ General ▸ Repository**, projects connected to a Lore Git
repository can choose how agent-job pull requests land:

- **Lore merges when green**: Lore's lander merges ready pull requests once
  checks pass (or immediately when no CI statuses are configured) and no
  reviewer has requested changes, stacking multiple ready pull requests cleanly
  when needed.
- **Leave for review**: Lore never merges automatically; members review and
  merge manually.

When a pull request merges into the default branch, Lore records the landed
commits on each referenced quest and transitions linked `landing` quests and
epics to `completed` automatically. From the pull request's right-hand rail,
members can also inspect linked quests and epics, agent jobs with token and
cost summaries, covered use cases and requirements, commit check statuses, and
click **Land this PR** to trigger the lander on demand.

## From the command line

| Command                    | What it does                                                             |
| -------------------------- | ------------------------------------------------------------------------ |
| `lore pr list`             | List pull requests (`--state open\|draft\|merged\|closed\|all`)          |
| `lore pr get <number>`     | Show PR metadata, reviews, comments, statuses, and optional `--diff`     |
| `lore pr create`           | Open a pull request (`--head`, `--base`, `--title`, `--body`, `--draft`) |
| `lore pr update <number>`  | Edit a pull request's title, body, or base branch                        |
| `lore pr ready <number>`   | Mark a draft ready for review, or pass `--draft` to convert to draft     |
| `lore pr comment <number>` | Post a general/inline comment, thread reply, or resolve/unresolve        |
| `lore pr review <number>`  | Submit `approved`, `changes_requested`, or `commented` review            |
| `lore pr close <number>`   | Close a pull request, or pass `--reopen` to reopen a closed one          |
| `lore pr merge <number>`   | Merge via `--strategy ff\|squash` with optional `--delete-branch`        |
| `lore code status <sha>`   | Upsert a commit status (`--context`, `--state`, `--description`)         |
| `lore job land <number>`   | Ask Lore's lander to land pull request `#<number>` immediately           |

See [The lore CLI](/lore/docs/reference-cli#pull-requests) for all flags.

## From an agent

Agents connected via MCP use `pr_list`, `pr_get` (with `diff: true`),
`pr_create`, `pr_update`, `pr_ready`, `pr_comment`, `pr_review`, and
`pr_close` instead of external CLI tools. For safety, `pr_merge` and
`code_status_set` are refused to agent job keys and chat agents so merges go
through Lore's lander or a human member and statuses come from CI rather than
the job being checked. See [MCP tools](/lore/docs/reference-mcp-tools#code).
