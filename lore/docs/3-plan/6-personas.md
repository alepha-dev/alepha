# Personas

A persona is someone, or something, your product is for: a shop manager, a
nightly indexer, an agent that answers support mail. Personas are who plays
your [use cases](/lore/docs/plan-use-cases), and the reason a requirement
exists at all.

Personas are part of the **Requirements** option of the **Plan** capability, a
switch under **Plan** in **Settings ▸ General ▸ Capabilities**. It is off until
you turn it on. Turning it off hides **Requirements** in the sidebar and
deletes nothing.

## The Personas tab

**Requirements** in the sidebar opens a page with three tabs: **Requirements**,
**Use cases** and **Personas**. The **Personas** tab draws one card per
persona, numbered `#A1`, `#A2` and so on, with its kind, its role and the
first line of its goals. The kind filter at the top shows **Human**,
**System** or **Agent** personas only.

![The Personas tab](/screenshots/lore/requirements-personas-light.png)

A banner says what is left **to cover**: the personas with no passing use
case, and the use cases never run.

**New persona** (also in the **Create** menu) opens the form:

| Field                           | What it holds                                              |
| ------------------------------- | ---------------------------------------------------------- |
| **Name**                        | How everyone calls them: `Léa`, `Indexer`.                 |
| **Kind**                        | **Human**, **System** or **Agent**.                        |
| **Role**                        | What they do, in a few words.                              |
| **Who they are**                | A paragraph, in Markdown.                                  |
| **Goals**, **Frustrations**     | What they come for, and what gets in their way.            |
| **App**, **Environment**        | The app copy they use: what **Open as** opens.             |
| **Realm**                       | The realm they sign into, among those the copy reports.    |
| **Alepha role**                 | The role the app gives them, among those the copy reports. |
| **Attributes**                  | `key=value` lines handed to the app when they sign in.     |
| **Demo account**, **Demo seed** | The e-mail they sign in with, and the seed of their data.  |
| **Areas**                       | The areas of the project they touch.                       |

On edit, the form also takes a **picture**, which their card shows on a
public demo's login page.

**Realm** and **Alepha role** are pickers once the app copy has reported its
roles, which an app built with Alepha does through its telemetry key at its
first report after a deploy. Until then the role is free text, and the form
says why. A role the copy does not run, an older free-text one included, is
flagged on the persona and in the coverage gaps of
[Traceability](/lore/docs/plan-traceability).

A persona with no demo account signs in as
`persona-<number>.<project>@personas.invalid`, an address no mail ever leaves
for.

Reading personas needs `persona:read`, which every rank has, the **Viewer**
included. Writing needs `persona:write`.

## A persona's page

Opening a card shows the persona's identity card on the left and its tabs:

- **Overview**: who they are, their goals and frustrations, and a **Changes**
  card when their scope changed.
- **Changes**: the quests completed since the persona's last run that touch
  them, each saying how it was found: through an epic covering one of their
  use cases, or because it mentions them (`[[#A2]]`). Below, **What's new for**
  the persona lists every such quest, release by release.
- **Showcase**: the latest recording of each of their use cases, per release,
  read from the evidence of their runs. The tab hides while there is no
  recording.
- **Activity**: who changed what, and when.

When a quest touching the persona completes after their last run, a banner
says the scope changed and how many use cases to verify again.

**Open as** opens the persona's app copy in a new tab, signed in as the
persona when the copy's **Persona sign-in** is on and has been deployed: Lore
mints a sign-in link valid about a minute, used once. On a copy where it is
off, the button opens the bare address, and its tooltip says why. The button
is hidden when the persona names no copy, or the copy is gone, and is refused
on a production copy whose persona sign-in was not confirmed. The robot
button, **Verify**, offers **Test** and
**Explore**, and opens the [Verify dialog](/lore/docs/plan-verify) for all the
persona's use cases. **Delete** is under the three dots.

## Signing in as a persona

An app built with Alepha signs its personas in with no password once its
copy allows it. Each copy has a **Persona sign-in** setting, on its
**Settings** tab (see [App instances](/lore/docs/ship-instances)):

| Access          | Who signs in as a persona                                                                        |
| --------------- | ------------------------------------------------------------------------------------------------ |
| **Off**         | Nobody: the default.                                                                             |
| **Agents only** | Lore: **Open as**, agents running a use case, and end-to-end tests, each through a sign-in link. |
| **Public demo** | The same, and anyone reaching the copy's login page, through its persona picker.                 |

- A setting other than **Off** on a copy named `production` asks you to
  confirm it, since anyone holding a link, or reaching the login page of a
  public demo, signs in with no password.
- It takes effect when the copy is next deployed: Lore redeploys it on its
  own a minute after the change, with the build it already runs.
- A copy that is a service of a stack ships with the stack's deploy, and its
  Compose file passes the setting on (see [Stacks](/lore/docs/ship-stacks)).
- A **Public demo** that is not protected says so: anyone reaching its login
  page signs in as any of its personas. [Protect the
  app](/lore/docs/ship-deploying) puts a password in front of it.
- A persona signs into an account of its own, which the app creates the
  first time and updates afterwards. Lore never signs a persona into an
  account somebody else made: an e-mail already taken refuses the sign-in.

### The persona picker of a public demo

A public demo copy's login page shows, under its sign-in form and an "or",
a **Sign in as a persona** button beside the other ways to sign in. It opens
the list of the personas bound to the copy, each with its picture, name and
title; picking one signs it in. Lore writes the personas into the copy when
it deploys it, at most 5,000 characters of them: past that, the deploy is
refused, saying how many personas fit, rather than leaving some out. Editing
a persona bound to a public demo redeploys the copy a minute later, so its
picker follows; a persona whose role the copy does not run blocks that
redeploy, and the persona's card in Lore says why.

## From the command line

```bash
lore persona list --project acme
lore persona create --name "Léa" --kind human --role "Shop manager"
lore persona get A1
lore persona comment add A1 --body "Interviewed on Tuesday"
lore persona signin A1   # prints a sign-in link, valid about a minute
```

See [The lore CLI](/lore/docs/reference-cli).

## From an agent

An agent reads and writes personas with `persona_list`, `persona_get`,
`persona_create`, `persona_update`, `persona_delete` and
`persona_comment_add`. It signs in as one with `persona_signin_url`, called
the moment it opens the browser: the link it answers is valid about a minute,
once, and is never written into a prompt or a message. A persona is referenced as `[[#A2]]` in any quest,
epic, folio or comment, and the reference becomes a link. The full list is in
[MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Use cases](/lore/docs/plan-use-cases): what personas do.
- [Verify and runs](/lore/docs/plan-verify): checking that they still can.
