# Releases

A release is a named goal that holds the work due to ship in it: `0.28.0`,
`demo-1`, `v1.0.0-rc.1`. It answers "what is in this version" while the work is
going on, and keeps a changelog of what shipped once it is published.

Releases are the **Releases** option of the **Plan** capability:
see [Capabilities](/lore/docs/project-capabilities). Creating, publishing and
deleting them needs a rank that may manage releases, which the owner has and a
plain **Member** does not by default (see
[Members](/lore/docs/project-members)).

## The releases page

**Releases** in the sidebar lists every release of the project, with its state,
its tag, its progress and its date. Click a row to open the release.

![The releases table, with each release's state and progress](/screenshots/lore/releases-light.png)

A release is in one of three states. **Open** is the usual one: work goes in it
and gets done. It is **Released** once published. A **Draft** release is planned
for later, and nothing in it can start (see
[Draft releases](#draft-releases)). The **State** filter keeps one of them.

Several releases are open at once, and that is the normal case: `0.28.0`,
`1.0.0` and `1.1.0` coexist, and a hotfix is a new release created beside the
one it patches. Nothing limits you to one open release, and nothing about a
release pauses.

## Creating a release

1. On **Releases**, click **+** (**New Release**).
2. Type its **Tag**: its name and its address, so keep it short (`0.1.0`,
   `demo-1`).
3. Tick **Create as a draft** if nobody should start its work yet (see
   [Draft releases](#draft-releases)).
4. Click **Create**.

On the release's page, **Edit** adds a **Title**, a **Target date**, the
release it **Depends on** and a **Description**. The target date is an
estimate: nothing enforces it.

⚠️ Changing a release's tag moves its URL, so links already shared stop
working, and [artifacts](/lore/docs/ship-artifacts) built against the old tag
drop off the release. The title is safe to change at any time.

### Creating the next version

A row's menu can offer to create the version that follows it, labelled with the
tag it would create: **Create 0.31.0**. It opens the same dialog with that tag
filled in and **Depends on** set to the release of that row, and nothing exists
until you confirm. Choose another release there, or clear the field to create it
on its own (see [Chaining releases](#chaining-releases)).

A row offers a version only when it is the highest release of its line:

- the next **major** from the highest release in the project;
- the next **minor** from the highest release within its major;
- the next **patch** from the highest release within its `major.minor`, and
  only once that release is published: a patch of something that has not
  shipped means nothing.

Whether a release is open or published decides nothing else. With `0.28.0` and
`0.29.0` published, and `0.30.0` and `1.0.0` open, the rows offer:

| Row      | Offers           |
| -------- | ---------------- |
| `0.28.0` | `0.28.1`         |
| `0.29.0` | `0.29.1`         |
| `0.30.0` | `0.31.0`         |
| `1.0.0`  | `1.1.0`, `2.0.0` |

Publishing `0.30.0` adds `0.30.1` to its row and leaves `0.31.0` where it is: a
far-future release planned early never stops the current line from moving.

The new tag keeps the row's `v` (`v1.0.0` offers `v1.1.0`), and a short tag is
completed to three numbers (`1.0` offers `1.1.0`).

A tag that is not a version offers nothing, and blocks nothing. `demo-1` gets
no entry, and it does not take the next major away from `1.0.0`, even though
the table sorts it after every version. A tag of four numbers or more, such as
`2026.9.13.1`, is left out the same way.

## Putting work in a release

Two things go in a release: **epics** and **quests**. Nothing is in a release
because it happened to be finished while the release was open. An epic or a
quest is in `0.28.0` because somebody put it there.

You attach from the work itself:

- an epic, with the **Release** row of its side panel;
- a quest, with the **Release** row of its side rail, or the **Release** field
  of its form;
- several quests or epics at once, by ticking rows on the **Quests** or
  **Epics** page and choosing **Release**.

The release's **Contents** tab lists what is in it, and **Remove** takes an
item out.

A quest can name a release itself, or follow its epic's:

- A quest that names **no** release, inside an epic that ships in `1.0.0`, is
  in `1.0.0`. Leaving it blank is what lets it follow its epic.
- A quest that names `0.28.0`, inside that same epic, is in `0.28.0`. Its own
  release wins over its epic's, and that is a real case rather than an error: a
  piece of a larger initiative can ship early.

When an epic gains a release, every quest of it that named none moves with it.
The ones that named their own keep it.

## Draft releases

A draft release is for work you plan now and nobody should start by mistake: a
`2.0.0` still being thought through while `1.4.0` ships. It wears a **Draft**
chip, and every list you pick a release from marks it, as **2.0.0 (draft)**.

**It holds only drafts.** A quest created in it is a [draft](/lore/docs/plan-quests#drafts),
and a quest to do that you move in becomes one. Lore refuses what cannot be a
draft, and says why: a quest already started, completed or on hold, an
[epic](/lore/docs/plan-epics) that is not a draft, and a quest of such an epic.

**Nothing in it can be marked ready or accepted**, a whole epic included. The
refusal names the release:

> Cannot mark quest #Q12 ready: release 2.0.0 is a draft, open it first.

A quest's own release counts before its epic's here too. A draft release cannot
be published either.

It opens in two ways:

- **Open release**, on its page or in its row menu;
- by becoming the [default](#the-default-release), whether you set it as the
  default or publishing the default hands it on.

Opening readies nothing: its quests and epics stay drafts, and you mark each
one ready when it is.

**Back to draft**, in the same two places, undoes it on an open release that is not the default and
holds nothing but drafts. Otherwise the refusal lists what is in the way.

The release's activity records each opening and each way back.

## Chaining releases

Releases do not wait for each other unless you say so. A release created from
[another one's row](#creating-the-next-version) depends on it unless you clear
the field. For one that exists already, when its work must not start before
another has shipped, open its page, click **Edit** and choose that release
under **Depends on**. Clear the field to take the link away.

**While the release it depends on is not published, no quest of the release can
be accepted.** Finishing every quest of the first release is not enough: what
frees the next one is **Publish**.

> Cannot accept quest #Q12: release 1.2.0 depends on 1.1.0, which is not
> published.

The release's page says **waits for 1.1.0** until then, and **after 1.1.0**
once it is published. A quest held back says **Waits for release** and names
the release at the top of its page, its **Accept** button is off, and its card
on the board wears the lock of a blocked quest. The prompts Lore ships that
work quests leave it out too.

What to know before you chain two releases:

- **A quest's own release counts before its epic's.** A quest that names
  `1.1.0`, inside an epic that ships in `1.2.0`, can start.
- **Only the start is held back.** Work already in progress goes on, and you
  can still assign, edit, hold or shelve a quest that waits.
- **Nothing is read from the version numbers.** `1.2.0` does not wait for
  `1.1.0` until its **Depends on** says so.
- **One release, in the same project.** Chain three by linking each to the one
  before it. A chain that would come back to itself is refused.
- **Deleting a release frees the ones that depended on it.**

## The release page

A release's page shows its tag, its state, its progress and its target date,
above five tabs:

- **Overview**: its description and where it stands.
- **Contents**: the epics and quests in it.
- **Flow**: its epics and their quests, drawn in the order they depend on each
  other.
- **Changelog**: the completed quests attached to it, as Markdown. **Copy** it,
  download it as `.md`, or **Save to Folios** to keep it as a
  [folio](/lore/docs/remember-folios).
- **Artifacts**: the builds pushed under the same tag (see
  [Artifacts](/lore/docs/ship-artifacts)).

The progress bar counts the quests in four groups: done, in progress, not
started and declined (shelved). A [draft](/lore/docs/plan-quests#drafts) counts
as not started: its row on **Contents** wears a **Draft** chip, and the Flow
draws it as **Draft**, so you see that nobody can take it yet.

## Publishing

On an open release's page, **Publish** stamps the date, renders the changelog
and freezes the four progress counts onto the release. From that moment it is
drawn entirely from its own record: completing a quest a month later cannot
rewrite what `0.28.0` shipped.

⚠️ Publishing is one-way. Nothing can be attached to a published release or
taken out of one.

Publishing announces the release only to those who asked: the bell on the
**Releases** page subscribes you, and **Settings ▸ Notifications** can
notify anyone of **Release published**, or post it to a Discord or webhook
channel (see [Notifications](/lore/docs/project-notifications)).

Publishing is final: there is no way back. To ship a fix after publishing,
create the next release and publish that.

### Releasing from the release page

A project whose release is done by a CI pipeline can start it from the release
itself: write a [prompt](/lore/docs/agents-prompts) that takes a release, and
pin it to the **Release view** and the **Release list**. The prompts button then
offers it on every open release whose work is done.

The agent checks and decides, and the pipeline does the work. A prompt for it:

```bash
lore prompt create release \
  --title "Release" \
  --source read \
  --pipeline release \
  --arg release:release:open \
  --arg "mode:choice:dry-run|real!" \
  --text @release.md
lore prompt update release --pin release --pin releases
```

with `release.md`:

```md
Release {{release.tag}} of {{project}}, as a {{mode.value}}.

1. Read the release and its changelog. Stop if a quest is still open, or if
   the last run of the default branch is not green.
2. Start the pipeline `release` with ci_dispatch, and follow it with
   ci_run_get until it ends.
3. When it fails, read the failing job with ci_job_logs and say why.
4. Reply with the version, what it ships, and the link to the run.
```

and a pipeline `release` whose manual dispatch has two inputs, `release` (a
string) and `mode` (a choice of `dry-run` and `real`). Lore fills both from the
run. Its steps read them as `LORE_INPUT_RELEASE` and `LORE_INPUT_MODE`:

```bash
version="$LORE_INPUT_RELEASE"
yarn build
if [ "$LORE_INPUT_MODE" = "real" ]; then
  git tag "$version"
  git push "https://x-lore-token:${LORE_GIT_TOKEN}@lore.example.app/acme.git" "$version"
  lore releases publish --tag "$version"
fi
```

[End to end](/lore/docs/build-end-to-end) has a whole pipeline to start from.

`dry-run` comes first, so it is the default. `real` asks for a confirmation, and
needs a rank that may run pipelines and manage releases.

## The default release

A project may name **one** release as its **default**: where a finished
quest lands when nobody said where it should go. **Set as default** and **Clear
default** are in a release's row menu and on its page, and the default wears a
**Default** badge.

It is a fallback, not a plan. Everything can still be filed by hand, and a
project with no default at all is a perfectly normal project. Creating a release
never makes it the default, and Lore never picks one for a project that has
none. The default is always open: a [draft release](#draft-releases) set as the
default opens at once, and the confirmation says so.

### What it catches

When a quest is completed:

- if it **names a release**, nothing happens;
- if it **follows its epic's** release, nothing happens;
- otherwise, if the project has a default and that default is still open, the
  quest lands in it, and the move is written in the quest's Discussion.

The middle rule is the one worth knowing. A quest with no release of its own
inside an epic that ships in `1.0.0` is already in `1.0.0`. Putting it in the
default would quietly move it out of that release's changelog and progress.

### When an epic starts

An epic that names no release takes the default **when it starts**, which is
the moment its first quest is accepted, and carries it down to every quest of
it that named none. A quest that was given its own release while the epic was
still a draft keeps it. Marking an epic ready attaches nothing: nothing has
started yet.

An epic does not take a default that itself
[waits for another release](#chaining-releases), since that would hold back the
rest of its quests. It starts with no release.

An epic started before the project had a default never gets one. Its quests
then land in the default one by one as they complete, and show on that release
as loose quests while the epic itself is in none. Attach the epic to a release
by hand to fix it.

### Publishing hands it on

Publishing the default release stops it being the default, since nothing can
be attached to a published release. The default then moves to the release
**next in line**: the lowest open release above the one you published whose
patch is `0`. In practice that is the next minor, or the next major once no
minor is left:

| Open when `0.29.0` (the default) is published | The new default |
| --------------------------------------------- | --------------- |
| `0.30.0`, `1.0.0`                             | `0.30.0`        |
| `1.0.0`                                       | `1.0.0`         |
| `0.29.1`, `1.0.0`                             | `1.0.0`         |
| `0.27.0`, `demo-2`                            | none            |

It never picks a patch or a prerelease (`1.0.0-rc.1`): a hotfix is filed by
hand, and catching loose work into it would put unrelated quests in its
changelog. It never moves backwards to an older release left open, and never
picks a tag that is not a version. When nothing qualifies, the project is left
with no default. The move is recorded in the new default's activity, naming
the release it came from.

A [draft release](#draft-releases) can be next in line. It opens as it becomes
the default, and its quests and epics stay drafts.

Publishing any **other** release leaves the default where it is.

## Deleting a release

A release is deleted from its row's menu, or several at once from a selection
in the table.

⚠️ This cannot be undone, and nothing refuses it, published releases and the
default included. What a delete costs:

- **The epics and quests in it are detached, not deleted.** They stay in the
  project, and afterwards name no release.
- **A published release takes its record with it.** Its changelog and the
  progress counts frozen when it was published exist nowhere else, and cannot
  be rebuilt once the release is gone.
- **Deleting the default leaves the project with none.** Unlike publishing, a
  delete hands the default to nobody: finished quests that name no release land
  nowhere until somebody sets a new default.

## From the command line

```bash
lore releases create --tag 0.31.0 --target-date 2026-12-01T00:00:00Z
lore releases update --tag 0.31.0 --depends-on 0.30.0
lore releases create --tag 2.0.0 --draft
lore releases update --tag 2.0.0 --no-draft
lore releases attach --tag 0.31.0 --epic 22
lore releases publish --tag 0.31.0
```

`--depends-on` [chains two releases](#chaining-releases), on `create` as on
`update`, where an empty string takes the link away.

`--draft` creates a [draft release](#draft-releases), or puts an open one back
to draft on `update`; `--no-draft` opens it.

`lore releases check` fails while the release still has unfinished quests,
which makes it a gate in a release script. See
[The lore CLI](/lore/docs/reference-cli) for every command.

## From an agent

Release tools name a release by its tag. `release_attach` puts an epic or a
quest in one, `release_changelog` reads its changelog, and
`release_set_default` moves the default (omitting the tag clears it).
`release_list` and `release_get` say which release is the default, and
`quest_complete` says so when the default caught the quest.

`dependsOn_tag` on `release_create` and `release_update` chains two releases,
and `release_list` and `release_get` say which one a release depends on.
`quest_list` and `quest_get` carry `waitsForRelease` on a quest held back.

`draft` on the same two tools creates a [draft release](#draft-releases), opens
one (`false`) or puts one back to draft (`true`). `release_list`, `release_get`
and `project_context` say which releases are drafts.

The full list is in [MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Epics](/lore/docs/plan-epics): the plans a release ships.
- [Artifacts](/lore/docs/ship-artifacts): the builds pushed under a release's
  tag.
- [Notifications](/lore/docs/project-notifications): who is told when a
  release is published.
- [Reports](/lore/docs/project-reports): how a release is progressing.
