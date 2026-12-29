# Traceability

Traceability answers three questions: is every requirement verified, is
this release ready to ship, and what does a requirement lead to. It is part
of the **Requirements** option of the **Plan** capability.

## The matrix

The **Matrix** tab of the Requirements page shows the chapters of your
specification against the epics covering them (**Chapter × Epic**) or the
personas they concern (**Chapter × Persona**). A cell is the number of
requirements there, in the colour of the worst one: **verified**,
**failing**, **in development** or **covered**. The last column, **None**,
counts the requirements no epic covers, or no persona is concerned by. The
filters set on the **List** tab apply here too.

![The traceability matrix with its impact chain and coverage gaps](/screenshots/lore/requirements-matrix-light.png)

Clicking a cell opens the chapter on the requirements it counts, and a
chapter's name opens all of them. Each requirement shows its use cases with
their latest result, or the value of the measure verifying it, and its
status. Clicking a requirement opens its **Impact chain**: the requirement, its criteria per use case, the epics
covering them, their quests and commits, the errors its criteria opened, and
its release.

## Release readiness

Picking a release in the **Release** filter shows its readiness: the Must
and Should requirements verified out of all, and the failing Musts by name.

By default this is a warning. **Block a release on a failing Must**, under
**Settings ▸ General ▸ Requirements**, makes it a rule: publishing a release
whose Must requirements fail is refused, naming them. The tab is listed while
the Requirements option is on.

## Coverage gaps

Beside the matrix, **Coverage gaps** counts what is missing. Clicking a line
lists it, each with its fix:

- **Requirements not verified**: each one's prompts button offers the prompts
  pinned on a requirement, **Draft use cases** by default, which drafts the
  use cases it needs.
- **Use cases without a requirement**.
- **Personas without a passing use case**.
- **Personas with a role their copy does not run**: pick one of the roles
  the app copy reports.
- **Epics without a use case**: draft their use cases the same way
  (**Draft an epic's use cases**), or
  **Mark as technical** an epic that has none on purpose (a migration, a
  logging change), which takes it out of the list.

## Exports

**CSV** downloads the requirements, one row each, with their chapter,
paragraph, priority, status, release and what verifies them. **Test book**
opens a page with every requirement per chapter, its criteria and their last
results, styled for print: **Print or save as PDF** saves it from the
browser.

## On the dashboard

A project with the Requirements option on can add six cards to its
[dashboard](/lore/docs/project-dashboard): **Requirement coverage**, **Release
readiness**, **Use case health**, **Not covered yet**, **Personas** and
**Coverage over time**, the last one drawn from a daily snapshot that starts
the day the option is on. **Needs you** lists the failing Musts, the stale
use cases and the changed specifications.

## From the command line

```bash
lore requirement coverage --project acme --release 2.4.0
lore prompt render draft-use-cases --set requirement=S5
```

See [The lore CLI](/lore/docs/reference-cli).

## From an agent

`requirement_coverage` answers the readiness counts, the failing Musts and
the five gap lists, for a release or the whole project, and `prompt_render`
or `prompt_run` on `draft-use-cases` (a requirement) or `draft-epic-use-cases`
(an epic) drafts the use cases a gap lacks. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Releases](/lore/docs/plan-releases): publishing what is ready.
- [Dashboard](/lore/docs/project-dashboard): the Requirements cards.
