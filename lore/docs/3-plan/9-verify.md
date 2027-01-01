# Tests and runs

Lore runs no test itself. An agent does: a **prompt** tells it what to play
and how, and a **run** records what came of it, one result per acceptance
criterion, with its evidence.

Tests and runs are part of the **Requirements** option of the **Plan**
capability. See [Personas](/lore/docs/plan-personas) for turning it on. The
prompts are [built-in prompts](/lore/docs/agents-prompts): they need the
**Prompts** capability too.

## The prompts

Each page offers its prompts on its prompts button, the item already filled
in, two entries each. **Copy "Test a use case"** copies the words to paste into
an agent; **Run "Test a use case"** runs them on the project's
[Agent host](/lore/docs/agents-prompts).

![The prompts of a use case](/screenshots/lore/requirements-pins-light.png)

| Prompt                               | On                    | What the agent does                                                                   |
| ------------------------------------ | --------------------- | ------------------------------------------------------------------------------------- |
| **Test a use case**                  | A use case            | Plays it, fixing nothing, and records one run.                                        |
| **Test a persona's use cases**       | A persona             | Plays every use case the persona acts in, one run each.                               |
| **Test a persona's stale use cases** | A persona             | The same, for the stale ones only.                                                    |
| **Test every stale use case**        | The Use cases page    | Plays every stale use case of the project, one run each.                              |
| **Explore as a persona**             | A persona             | Uses the app in their shoes and comments every friction on them.                      |
| **Write the end-to-end spec**        | A use case            | Writes one test per criterion, on the run's branch `b/<job>`, under a quest it files. |
| **Prepare a demo**                   | A use case            | Writes the demo script and the data it needs.                                         |
| **Import a specification**           | The Requirements page | Turns a folio's requirements into requirements; the dialog asks it.                   |
| **Draft use cases**                  | A requirement, a gap  | Drafts the use cases that would verify it.                                            |
| **Draft an epic's use cases**        | An epic, a gap        | Drafts the use cases an epic delivers.                                                |

**Settings ▸ Prompts** pins a prompt to other pages, or unpins it. For what
becomes of the end-to-end spec's branch, see
[How the work lands](/lore/docs/agents-prompts#how-the-work-lands).

### On a build of its own

A test or an explore never plays a deployed copy, and never production. The
agent builds the app in its own checkout (on an Agent host, the ref the job
was given), starts the **built** server, and plays it in a browser with
`playwright-cli`. The prompt carries the environment to start it with, as
shell `export` lines:

```sh
export APP_SECRET='…'          # drawn for this prompt, thrown away after
export SERVER_HOST='127.0.0.1'
export SERVER_PORT='24817'     # drawn at random: another free port if taken
export LORE_PERSONA_MODE='local'
export LORE_PERSONA_KEY='…'    # drawn for this prompt
export LORE_PERSONAS='{"v":1,"personas":[…]}'
export SITE_GATE_USERNAME=''
export SITE_GATE_PASSWORD=''
```

- The secrets are new at every copy or run, and belong to nobody: a deployed
  copy's key never leaves Lore.
- The server listens on `127.0.0.1` only, since anyone reaching its login
  page could sign in as a persona: in `local` mode the app refuses to start
  on any other address.
- `LORE_PERSONAS` holds the personas the run plays: a use case's actors, or
  a persona and those it plays with. The site gate is left off.

### Signing in

An agent never types a password and never makes an account of its own. The
app installs [`@alepha/lore/personas`](/lore/docs/plan-personas), and with the
environment above:

1. On a login page that shows the persona picker, it picks the persona.
2. Without the picker (an app with `AlephaLorePersonas` alone), it posts the
   form the picker would, from a page of the app, to `/_lore/persona`, with
   the persona's id the prompt prints beside its reference.

A criterion that needs the persona's role is **Not run**, with the reason,
when the app does not install `@alepha/lore/personas`, or when the persona's
e-mail is already taken by an account the app's own seed made.

The run is recorded with no app and no environment, and its note names the
build played: its branch or ref, and its commit.

## Runs

A run is recorded by an agent, by CI, or by hand. It holds one result per
criterion (**Passed**, **Failed** or **Not run**), who ran it, where and
when. The use case's **Runs** tab lists them, and its last result shows on
the Use cases page.

A run goes **stale** when a quest of an epic covering the use case
completes after it, or when the scenario changes: run it again. A banner on
the use case says so.

A failed criterion opens an error in the project's
[errors inbox](/lore/docs/ship-errors) once every quest covering the use case
is done, and only when the project has Ship's **Track apps** option on. While
the quests are open, the failure is **In development** and opens nothing. A
later pass resolves the error.

A failed criterion's note reads best for a person when it uses these
labels, one per line:

```text
Expected: choosing a region narrows every chart.
Seen: only the orders chart narrows.
Also: the region picker offers no store.
Details: page /overview, region north. Repro: Overview, then Region.
```

The Runs tab shows **Expected**, **Seen** and **Also** as rows, and folds
**Details** under them for whoever fixes it. A note without these labels
shows as written. The test prompts ask for this shape.

### Evidence

Screenshots and recordings are attached to a run, on a criterion or a step,
up to 50 MB a file. They are kept for the current release and the three
before it, and within a release only for the latest run of each use case.
An older run keeps its results and shows "recording no longer kept".

### From Playwright

A project's end-to-end specs can record their runs themselves. Tag a test
with its use case and criterion, and add Lore's reporter:

```ts
// playwright.config.ts
export default defineConfig({
  reporter: [["list"], ["@alepha/lore/playwright"]],
});
```

```ts
test("the discount shows @U7 @C2", async ({ page }) => {
  // ...
});
```

A test signs in as a persona with the `loginAs` fixture, through a sign-in
link Lore mints for the copy under test, with no password:

```ts
import { expect, test } from "@alepha/lore/playwright/fixtures";

test("the discount shows @U7 @C2", async ({ page, loginAs }) => {
  await loginAs(); // the first persona of #U7; or loginAs("A3"), loginAs("Léa")
  await page.goto("/cart");
});
```

It reads `LORE_URL`, `LORE_API_KEY` (an API key of yours, not an agent job's),
`LORE_PROJECT`, `LORE_APP` and `LORE_ENV`, like the reporter.
`saveStorageState(browser, "A3", path)` signs a persona in once, for a setup
project whose tests start signed in.

## From the command line

```bash
lore prompt render test-use-case --set useCase=U7
lore prompt run test-persona --set persona=A2
lore usecase run record U7 --by agent --result "C1=passed,C2=failed:no discount" --note "main 3f2a91c"
lore attachments push --run 41 --criterion C2 screenshot.png
```

See [The lore CLI](/lore/docs/reference-cli).

## From an agent

`prompt_render` returns a prompt's words, `prompt_run` runs it on an Agent
host, and `usecase_run_record` records a run. An agent following a test
prompt plays the criteria, records one run per use case, and fixes nothing.
`usecase_run_attachment_add` answers the command that attaches a screenshot
to the run, on the criterion it shows. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Traceability](/lore/docs/plan-traceability): what the runs add up to.
- [Personas](/lore/docs/plan-personas): the showcase of their recordings.
