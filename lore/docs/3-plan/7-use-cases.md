# Use cases

A use case is one goal a persona reaches with your product, written as a
scenario: who acts, the steps, the alternatives, and the acceptance criteria
that say it works. Use cases are what [requirements](/lore/docs/plan-requirements)
are verified by, and what a run checks.

Use cases are part of the **Requirements** option of the **Plan** capability.
See [Personas](/lore/docs/plan-personas) for turning it on.

## The Use cases page

**Use cases** in the sidebar opens a page that lists every use case, numbered
`#U1`, `#U2` and so on, grouped by **Persona** on a first visit. **Group by**
also offers **Epic**, **Status** and **None**, and is remembered for the
project. A group folds with a click on its title.

![The Use cases page](/screenshots/lore/requirements-use-cases-light.png)

The counters at the top filter the list by **Last result**: **Passed**,
**Failed**, **In development**, **Never run** and **Stale**. Each row shows
the use case's actors, its status, how many quests of its epics are done
(**Development**) and its last result. **Persona** and **Status**, in the
**Filter** menu, narrow the list. The prompts button offers **Test every stale
use case**, one agent job over all of them (see
[Tests and runs](/lore/docs/plan-verify)).

## Writing a use case

**+** (**New use case**), above the list, opens the form:

- **Title**, **Priority** and **Preconditions**.
- **Actors**: the personas who play it, one **Primary**, others
  **Beneficiary** or **System**.
- **Steps**: numbered, each played by an actor or by the system. A step can
  cite another use case with `[[#U7]]` instead of copying its scenario.
- **Alternatives**: what happens otherwise, keyed `4a`, `4b`.
- **Acceptance criteria**: `C1`, `C2`, each a sentence or **Given**, **When**,
  **Then**, and how it is checked (**Agent**, **Manual** or end-to-end). A
  criterion's key is never reused, even after it is removed.
- **Starting data**, **Automated test** and **Test tag**: where its data and
  its end-to-end spec live.

Changing the steps or the criteria bumps the scenario's version, which makes
its last run stale.

## A use case's page

The page shows the scenario as **Steps** or **Lanes** (one lane per actor),
its acceptance criteria and the requirement each one verifies. **Export as
Gherkin** copies it as a feature file. The prompts button offers its
[prompts](/lore/docs/plan-verify): **Test a use case**, **Write the
end-to-end spec** and **Prepare a demo**.

In **Steps**, a click on a use case a step cites unfolds its scenario in
place, and the use cases that one cites unfold in turn, three levels deep at
most; Ctrl or Cmd + click opens its page instead. **Open all** and **Close
all**, above the steps, act on every one. A use case already open above in the
same branch does not unfold again.

The other tabs:

- **Coverage**: the epics covering the use case and their quests. An epic
  covers a use case when it delivers it; **Development** is how many of
  their quests are done. Each epic folds from its count (**n / m done**),
  and an epic whose quests are all done starts folded.
- **Runs**: every recorded run, newest first, with one result per criterion
  and its evidence.
- **Activity**.

![A use case's page](/screenshots/lore/requirements-use-case-light.png)

### Validation

A use case is **Draft** until someone validates it. **Request validation**
records **Use case validation requested**, which tells whoever subscribed to
it on **Settings ▸ Notifications**, and nobody else. A member holding
`usecase:validate` (the owner and Admins by default) answers with **Validate** or **Request changes**, with a note.
A validated use case edited afterwards goes back to **Ready**.

## From the command line

```bash
lore usecase list --project acme
lore usecase create --title "Apply a promo code" --actor A1 \
  --criteria '[{"text":"The discount shows"}]'
lore usecase get U7
lore usecase link epic U7 --epic E5
lore usecase validate U7 --decision validated --note "Matches the spec"
```

See [The lore CLI](/lore/docs/reference-cli).

## From an agent

An agent works with `usecase_list`, `usecase_get`, `usecase_create`,
`usecase_update`, `usecase_delete`, `usecase_comment_add`,
`usecase_link_epic` and `usecase_validate`. `usecase_create` assigns the
criteria keys. A use case is referenced as `[[#U7]]`. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Requirements](/lore/docs/plan-requirements): what the criteria verify.
- [Tests and runs](/lore/docs/plan-verify): recording whether it works.
