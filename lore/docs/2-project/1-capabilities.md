# Capabilities

A project is a container: a name, an address, its members, and the parts of
Lore it uses. Those parts are its **capabilities**: the four pillars, **Plan**,
**Remember**, **Build** and **Ship**, and four general ones, **Activity**,
**Chat**, **Prompts** and **Reports**. A team that only wants a wiki turns on
Remember alone; a team that plans, documents, operates and talks about a
product turns on everything. With Build, the code itself lives in Lore.
Otherwise it lives on GitHub or GitLab: the project names its repository in
**Settings ▸ General**, and its commits link there.

## The general capabilities

| Capability   | Where it lives                                   | What it is for                                                                   |
| ------------ | ------------------------------------------------ | -------------------------------------------------------------------------------- |
| **Activity** | Project sidebar (Activity)                       | Every change made in the project, newest first. On by default.                   |
| **Chat**     | Sidebar switch (**Chat**)                        | Project rooms and direct messages. Off by default.                               |
| **Prompts**  | Sidebar switch (**Bots**), Settings & footer bar | Prompts and autonomous job sessions running on your machines. On by default.     |
| **Reports**  | Project sidebar (Reports)                        | Figures over a period. See [Reports](/lore/docs/project-reports). On by default. |

"By default" is what the **New Project** wizard gives. A project made with
`lore project create` starts with Ship only.

## The four pillars

| Capability   | Sidebar entries                                                      | What it is for                                                                                |
| ------------ | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| **Plan**     | Quests, Epics, Releases, Feedback, Personas, Use cases, Requirements | The work: what is planned, in progress, shipped and asked for.                                |
| **Remember** | Folios                                                               | The memory: linked notes, files and their history.                                            |
| **Build**    | Code                                                                 | The code: git repositories hosted on Lore. See [Repositories](/lore/docs/build-repositories). |
| **Ship**     | Apps, Errors, Stacks, Artifacts                                      | What you run: deploys, analytics, errors and checks.                                          |

A capability is the pillar; the things inside it keep their own names. A quest
is still a quest and a deploy is still a deploy: Ship is where deploys live.

Some things belong to every project, whatever its capabilities: the
[dashboard](/lore/docs/project-dashboard), [members and
ranks](/lore/docs/project-members) and
[notifications](/lore/docs/project-notifications). A project with every
capability off is still a project with members and a dashboard.

## Options

Most capabilities have options, so that a small project is not shown a page it
will never use. An option that is off hides its menu entry and its fields.

**Plan**

A list of quests and a board are always there when Plan is on. See
[Quests](/lore/docs/plan-quests).

| Option                                | What it adds                                                                                                                         |
| ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Epics**                             | Bounded initiatives that group quests. See [Epics](/lore/docs/plan-epics).                                                           |
| **Releases**                          | Named versions that ship. See [Releases](/lore/docs/plan-releases).                                                                  |
| **Estimates**                         | A planned duration on each quest.                                                                                                    |
| **Timer**                             | The time a quest actually took.                                                                                                      |
| **Reminders**                         | A nudge to whoever holds a quest that has gone quiet.                                                                                |
| **Cost**                              | What working each quest cost, on quests, epics and the dashboard. See [What a quest cost](/lore/docs/plan-quests#what-a-quest-cost). |
| **My quests**                         | A pane beside the Quests pages listing the quests assigned to you, for every member.                                                 |
| **Feedback**                          | A request form for your users and an inbox to triage what they send. See [Feedback](/lore/docs/plan-feedback).                       |
| **Requirements**                      | Personas, use cases and requirements, verified by runs. See [Requirements](/lore/docs/plan-requirements).                            |
| **Block a release on a failing Must** | Refuses to publish a release while one of its Must requirements fails; off, it is only a warning. Needs **Requirements**.            |

**Remember** has no option: everything it adds comes with the capability.

**Reports**

| Option      | What it adds                                                                                        |
| ----------- | --------------------------------------------------------------------------------------------------- |
| **Quality** | Coverage and test counts pushed by CI, a tab of Reports. See [Quality](/lore/docs/project-quality). |

**Ship**

| Option            | What it adds                                                                                                  |
| ----------------- | ------------------------------------------------------------------------------------------------------------- |
| **Track apps**    | Analytics, vitals and errors reported by your apps. See [Telemetry](/lore/docs/ship-telemetry).               |
| **Monitor apps**  | Checks on websites, ports, certificates and scheduled jobs. See [Healthchecks](/lore/docs/ship-healthchecks). |
| **Deploy apps**   | Pushing a build to a machine you own. See [Deploying an app](/lore/docs/ship-deploying).                      |
| **Deploy stacks** | Apps and services deployed together from one Compose file. See [Stacks](/lore/docs/ship-stacks).              |

## Turning one on or off

Click the cog button beside the project name at the top of the sidebar to enter
Settings mode — the sidebar switches to **Back to project** and the visible
settings sections — then open **General ▸ Capabilities**. The page opens with
**General**: Activity, Chat, Prompts and Reports, with Reports' Quality option.
Each pillar follows, a switch with the options that add a sidebar entry beneath
it; Ship lists all its options there. Plan's other options are on **Settings ▸
Quests**, and **Block a release on a failing Must** on **Settings ▸ Quests ▸
Requirements**.

![The Capabilities tab of a project's settings](/screenshots/lore/capabilities-light.png)

Turning a capability off:

- removes its entries from the sidebar and its results from search;
- refuses new writes to it, from the browser, the command line and agents
  alike, with a message that names the capability;
- **deletes nothing**. Turn it back on and every quest, folio or app is where
  you left it.

Prompts runs every agent in a project: turning it off also stops the agent
work Plan's pages offer, such as working a quest, reviewing an epic's plan and
triaging feedback. See [Prompts](/lore/docs/agents-prompts).

The owner and the **Admin** rank can switch capabilities. Another rank can be
given that right in the **Ranks** tab ("Turn capabilities on and off").

## The rest of a project's settings

**Settings ▸ General ▸ Details** holds the project itself:

- **Icon** and **Name**. Renaming a project changes its address, and frees the
  old one for someone else to take.
- **Preferred Language**: the language agents should write quests and folios
  in.
- **Repository**: where the project's commits live. Once it is set, the commits
  recorded on a quest become links, and the project's header shows the Git
  logo, which opens the repository in a new tab.
- **Archive project** hides it from the switcher, search and the home page
  without deleting anything, and makes it read-only: everything in it can be
  read, nothing can be changed, from the browser, the command line or an
  agent, until it is unarchived. An instance administrator can archive and
  unarchive any project from **Admin ▸ Projects**.

⚠️ **Delete this project** removes the project and everything in it, for good.
Only the owner can do it.

Three capabilities have a settings section of their own: Plan has **Quests**
(the tabs **Quests**, **Kanban**, **Areas**, **Tags** and **Feedback**, and
**Requirements** when that option is on), Build has **Pipelines**
and Prompts has **Prompts**. Two add to an existing section: Ship adds its
**Errors** settings to **Settings ▸ Quests ▸ Feedback** when Plan is on too, and Reports'
Quality option adds a **Reports** tab to **General**. **Bots** is a section too,
with Chat on or off, once the project can run a
[bot](/lore/docs/project-bots).

## From the command line

```bash
lore project capability list -p acme
lore project capability enable ship -p acme --option uptime
lore project capability enable plan -p acme --option feedback
lore project capability disable remember -p acme
```

`enable` also changes the options of a capability that is already on; options
you do not name keep their value. On a capability that is off, it starts from
the options the settings switch turns on by default (Ship comes on with
`track`), then applies the ones you name. See
[The lore CLI](/lore/docs/reference-cli).

An agent does the same with the MCP tools `project_capability_list` and
`project_capability_set`. See [MCP tools](/lore/docs/reference-mcp-tools).

## Next

- [Members and ranks](/lore/docs/project-members): who is in the project and
  what each person can do.
- [Dashboard](/lore/docs/project-dashboard): the page a project opens on.
- [Quests](/lore/docs/plan-quests): the heart of Plan.
