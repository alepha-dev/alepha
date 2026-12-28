# Apps and instances

The **Ship** capability is where a project keeps track of what it runs. This
page explains the three words the other pages in this section rely on: app,
instance and sigil.

Ship is switched in **Settings ▸ General ▸ Capabilities**. Each thing it does is an option you turn
on when you need it. See [Capabilities](/lore/docs/project-capabilities).

## What you can do with it

| You want to                                         | Option            | Works with               | Page                                          |
| --------------------------------------------------- | ----------------- | ------------------------ | --------------------------------------------- |
| Know when a site, a port or a nightly job goes down | **Monitor apps**  | Anything with an address | [Healthchecks](/lore/docs/ship-healthchecks)  |
| Run services from a Compose file on your server     | **Deploy stacks** | Any Compose file         | [Stacks](/lore/docs/ship-stacks)              |
| See visitors, page speed and errors                 | **Track apps**    | Apps built with Alepha   | [Telemetry](/lore/docs/ship-telemetry)        |
| Build, deploy and roll back from Lore               | **Deploy apps**   | Apps built with Alepha   | [Deploying an app](/lore/docs/ship-deploying) |

Healthchecks and stacks need nothing from this page: go straight to theirs.
The rest of this page is for telemetry and deploys.

## An app is a name, an instance is a copy

An **app** is just a name: `web`, `api`, `docs`. What Lore keeps is one
**instance** per deployed copy of it: the app in one environment, written
`web/production`.

The environment is a free label, not a fixed list. `production` and `staging`
are the usual ones, but `eu-production`, `pr-1841` or a customer's name work
the same, and how finely you slice is your decision.

The project's **Apps** page lists every instance.

![The Apps page, listing three instances of two apps](/screenshots/lore/apps-light.png)

## Adding an instance

1. Open **Apps** and click **+** (**New app**).
2. Under **App**, pick an app you already have or type a new name (lowercase
   letters, digits and hyphens).
3. Under **Environment**, name the copy.
4. Tick **Create a sigil too** if this copy will report telemetry.

Creating an instance records that a copy runs somewhere. It changes nothing
outside Lore. An instance's page then offers three optional next steps, and
each one unlocks something:

| Step                       | What it is                                        | What it unlocks                                            |
| -------------------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| **Create a sigil**         | The key this copy reports with.                   | The Analytics, Vitals and Errors tabs.                     |
| **Pin an address**         | Where this copy lives, if it will not say itself. | A link to it, and a healthcheck prefilled.                 |
| **Choose a deploy target** | The machine or account this copy deploys to.      | The Deploy and Environment tabs, and Backups on a machine. |

## The sigil

A **sigil** is the credential one instance reports with. You create it from
the instance's **Settings** tab, or with the instance itself. Its token is
shown once: paste it into the app's configuration as `SIGIL_KEY`.
[Telemetry](/lore/docs/ship-telemetry) explains the wiring and what is sent.

One sigil belongs to one instance, so `web/production` and `web/staging` never
mix their numbers.

⚠️ **Removing a sigil removes what that instance has reported**: its views,
vitals, visitors and errors leave the project. If a token has leaked, **rotate**
it instead. The app stops being accepted with the old token at once, and all
its history stays.

## An instance's page

An instance's page has one tab per concern. A tab appears when there is
something behind it.

| Tab             | What it shows                                                                                        |
| --------------- | ---------------------------------------------------------------------------------------------------- |
| **Overview**    | Its address, its last report, and what it sends beside what Lore accepts.                            |
| **Uptime**      | Its monitor's checks, while the copy is monitored. See [Healthchecks](/lore/docs/ship-healthchecks). |
| **Analytics**   | Visitors and page views. See [Telemetry](/lore/docs/ship-telemetry).                                 |
| **Vitals**      | Web Vitals, per page.                                                                                |
| **Errors**      | The errors this copy reported.                                                                       |
| **Deploy**      | Deploy and roll back. See [Deploying an app](/lore/docs/ship-deploying).                             |
| **Environment** | The variables and secrets the copy runs with.                                                        |
| **Backups**     | The backups of a copy deployed to a machine.                                                         |
| **Settings**    | Its names and address, its sigil, and where it deploys.                                              |

## Which quests a copy runs

For a copy Lore deploys, the **Overview** tab has a **Quests** card: the done
quests this copy does not run yet, linked to each one, and the quests it does
run. The **Apps** list shows the same count as **N behind** beside the
version, and the **Deploy** tab lists, on each run, the quests it put live
(`+`) and the ones it took down (`-`), so a rollback shows what it removed.

**Behind** counts the project's completed quests that have at least one
recorded commit and whose commit is not in the history of the commit the copy
runs. A quest closed with no commit never counts, and neither does one
completed before the copy first deployed a commit: the copy was never waiting
for it. Nor does a quest still **landing**, its branch not landed yet:
no deploy can ship a commit the default branch does not hold. What a copy runs is read
from the commit its newest successful deployment shipped, as Lore recorded it
when that build was pushed
([What a push records](/lore/docs/ship-artifacts#what-a-push-records)).

A commit recorded on a quest after the build that holds it was pushed (a
quest closed on an earlier fix, say) is in no history Lore recorded. When the
project is connected to a GitHub repository, Lore asks GitHub whether that
commit is in the one the copy runs, once per pair of commits, and counts the
quest as run rather than behind. Without one, the `lore` CLI answers instead
when it pushes a build: Lore names the commits it cannot place, the CLI asks
its own clone (`git merge-base --is-ancestor`) and sends back the ones in the
pushed commit's history. A quest only a build pushed by an older CLI could
place stays behind. For an app that declares its paths, such a quest leaves the
behind count but is not listed among the quests the copy runs, since which
paths its commit touched is not known.

- **Unknown**, never a count, when Lore cannot say: the build was pushed before
  Lore recorded commits, from a shallow clone, or with no commit at all. The
  card says which, and the Apps list shows no badge.
- In a repository holding several apps, say which paths each app is built
  from and a copy runs only the quests whose commits changed them
  ([A repository holding several apps](/lore/docs/ship-artifacts#a-repository-holding-several-apps)).
  A copy is still "behind" on done quests for the other apps merged since its
  last deploy: that count follows commits, and which paths a commit changed is
  only known once a build of it is pushed.

## Moving an app to another project

**Settings ▸ Move to another project** on any of its copies, or:

```bash
lore apps move web --to storefront -p acme
```

The whole app moves, with every copy. Nothing is redeployed: each copy keeps
its address, its deployed name, its secrets and its sigil, so it goes on
running and reporting. Its analytics, errors, builds, deploys and monitors go
with it.

You need to manage apps, sigils and deploys in both projects. The move is
refused until:

- the machine or account each copy deploys to is lent to the other project;
- no copy is being deployed, belongs to a stack, or lets personas sign in;
- the other project has no app of that name.

An error both projects know becomes one, with the other project's status. What
belongs to the project stays behind: its error ignore rules, registry
credentials, dashboards and automations. Point the app's CI at the other
project before its next deploy.

## From the command line

```bash
lore sigil create -p acme --app web --env staging
lore sigil list -p acme
```

`lore sigil create` creates the instance when it does not exist yet, and prints
the token once. See [The lore CLI](/lore/docs/reference-cli).

## Next

- [Telemetry](/lore/docs/ship-telemetry): wire an app and read what it
  reports.
- [Healthchecks](/lore/docs/ship-healthchecks): watch an address from the
  outside.
- [Deploying an app](/lore/docs/ship-deploying): ship a build to a machine you
  own.
- [Machines](/lore/docs/project-hosts): the servers you deploy to.
