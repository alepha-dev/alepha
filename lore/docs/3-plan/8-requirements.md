# Requirements

A requirement is one line of your specification: "the discount is visible
before payment", "a replayed webhook never charges twice". Each one is
verified by the acceptance criteria of [use cases](/lore/docs/plan-use-cases),
or by a measure from your app, and ships in a release.

Requirements are part of the **Requirements** option of the **Plan**
capability. See [Personas](/lore/docs/plan-personas) for turning it on.

## The Requirements page

**Requirements** in the sidebar opens a page whose **List** tab lists every
requirement, numbered `#S1`, `#S2` and so on, grouped by chapter. The
counters at the top filter by status; below them, the **Filter** menu adds
**Type**, **Priority**, **Verified by** and **Release**.

A chapter's line says how many requirements it holds, a bar of their
statuses, how many of their criteria passed, and the worst status among them.
With more than 50 requirements the chapters start folded: clicking one opens
it.

![The Requirements page with a requirement open](/screenshots/lore/requirements-list-light.png)

| Status             | Means                                                                           |
| ------------------ | ------------------------------------------------------------------------------- |
| **Verified**       | Every criterion verifying it passed on its use case's last run.                 |
| **Failing**        | A criterion failed, and every quest of the epics covering its use case is done. |
| **In development** | A criterion failed while those quests are still open.                           |
| **Covered**        | Criteria verify it, and none has run yet.                                       |
| **Not covered**    | Nothing verifies it.                                                            |
| **No data**        | A measure verifies it and has no point yet.                                     |

**+** (**New requirement**), above the list, opens the form: its **Statement** in one sentence, its
**Type** (**Functional**, **Non-functional** or **Constraint**), its
MoSCoW **Priority** (**Must**, **Should**, **Could**, **Won't**), and its
**Chapter** and **Paragraph** as the specification numbers them.

### The detail pane

Clicking a requirement opens its pane: the epics covering it, the personas
behind it (through its use cases), its release, and the criteria verifying
it. A criterion is linked to a requirement from the use case.

**Release** is filled from the epics covering it: when one of them sits in a
release, the requirement ships there (**auto**). Changing it moves those epics
too, after a confirmation that names them. With no covering epic in a
release, it is set **by hand**.

### A requirement from a folio

A requirement can name the folio it comes from, and the heading of its
section. When that section changes, the requirement shows **Source changed**
and the pane shows what changed. **Update the requirement** takes the new
text, **Keep** dismisses the change. **Import a specification** is a prompt
on the prompts button of the Requirements page: its dialog asks the folio, and
the agent splits it into requirements.

## Agent prompts need Prompts

Testing a use case or a persona, exploring the app as a persona, importing a
specification and drafting use cases are [prompts](/lore/docs/agents-prompts),
built-ins like every other one: they need the **Prompts** capability. A
project with Requirements on and Prompts off shows none of them, on any
page.

## Verified by a measure

A non-functional requirement is verified by a measure rather than a use case.
In the form, **Verified by** offers **A web vital**, **A monitor's
availability**, **A monitor's latency** and **An API's latency**:

- a web vital (LCP, INP or CLS) at a percentile, for a path pattern of the
  app's sigil (`/checkout/*`);
- the availability of a monitor, in percent;
- the latency of a monitor, at a percentile. A push monitor has none: the app
  calls Lore, so there is nothing to time;
- the latency of the app's server at a percentile, on the routes a pattern
  matches (`/api/orders/*`), for one HTTP method or all of them. Only
  successful answers count.

Each is read on an app copy (production by default), against a threshold,
over a window (7 days by default). Lore evaluates every measure once an hour
and when you save it, and the pane shows the value, since when it holds, and
the last 14 days. A vital and an API latency need Ship's **Track apps**
option, a monitor needs **Monitor apps**; without them, or without a point in
the window, the requirement shows **No data**. A monitor's latency counts its
successful checks only: when every check in the window failed, it shows
**No data** too. A vital and an API latency also
need an app built with Alepha, whose sigil reports them; a monitor's measures
work for any address Lore checks, whatever the app is built with.

## From the command line

```bash
lore requirement list --project acme
lore requirement create --statement "The discount is visible before payment" --priority must
lore criterion link --usecase U7 --key C2 --requirement S5
lore requirement set release S5 --release 2.4.0
lore requirement update S15 --metric-kind latency --metric-threshold 300
```

See [The lore CLI](/lore/docs/reference-cli).

## From an agent

An agent works with `requirement_list`, `requirement_get`,
`requirement_create`, `requirement_update`, `requirement_delete`,
`requirement_set_release` and `criterion_verify_link`. `requirement_update`
takes a measure through its `metric_*` parameters. A requirement is
referenced as `[[#S5]]`. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Tests and runs](/lore/docs/plan-verify): turning criteria into results.
- [Traceability](/lore/docs/plan-traceability): what is covered, and what a
  release is ready to ship.
