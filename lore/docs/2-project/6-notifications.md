# Notifications

Lore tells you about what happens in a project only because a subscription
asks it to: yours, which you choose, or one a manager chose for you, on
**Settings ▸ Notifications**. Nothing reaches you outside a subscription, and
nothing is emailed to you or sent to your phone unless a subscription says so.
The only exceptions are the messages your account itself needs (sign-in codes,
password resets, address checks), project invitations, a
[quest reminder](#quest-reminders) you set yourself, and a prompt's reply,
mailed to the member its run names in its member argument.

Lore creates two subscriptions for you: to [your mentions](#mentions), in the
app and on your phone, when you join a project, and to **Your agent account ran out of
credit**, in the app and by email, the first time an
[agent account](/lore/docs/project-accounts) you added, or one a job you
started runs on, runs out.

This page covers the subscriptions, the channels they travel on, and the
messages you can turn off.

## The bell and the inbox

The bell in a project's header shows how many messages you have not read,
across **every** project, and opens a list of the latest ones. **See all**
opens the full inbox: the **Inbox** section of your account dialog, on all
projects.

In the inbox:

- A message shows its title, a preview, its project and when it arrived. An
  unread one has a dot and a heavier title.
- Clicking a message marks it read and opens what it is about.
- **Mark all read** marks every message the list shows.
- **Project**, in the **Filter** menu, narrows the list to one project; without
  it, the list shows every project.
- The search box filters what is loaded on the page, by title and preview.
  Reaching the pager's last page loads the next 25.

The count also shows on the browser tab, on every page of Lore: the tab's
title starts with it, `(3) Acme`, and its icon carries a red dot. Both follow
the inbox as messages arrive and are read, in a tab in the background too, and
go away at zero.

The inbox belongs to your account, not to a project: the bell, the account
dialog and the command palette, under **Notifications**, are the ways in. A
link ending in `?account=inbox` opens it from anywhere in Lore.

Messages are yours alone: nobody else can read them, and there is no permission
to grant.

## Mentions

`@name` in a comment (a quest's, a feedback item's, a use case's, a
persona's, an error's) or in a chat message tells the member named. It is a
project event like the others, **You are mentioned**, with one difference: it
is personal. It is only ever told to the member it names, through their own
subscription: a manager cannot subscribe somebody else or a channel to it,
and no prompt starts on it.

- **Joining a project subscribes you to your mentions, in the app and on your
  phone.** Your phone gets them once you are signed in on
  [the mobile app](/lore/docs/start-mobile-app). Never by email: add **Email**
  to the row yourself if you want it.
- **The row is yours.** It is listed on **Settings ▸ Notifications** like any
  other: edit how it tells you, pause it, or stop it. Only you can: a manager
  sees it but cannot change it for you. Once stopped, it stays stopped: Lore never
  writes it again while you remain a member.
- **Your own text never mentions you**, except a comment an agent writes as
  you: `@name` in it reaches that member, the owner of the API key the agent
  works as included. That is how an agent asks you for a decision.
- **A chat mention waits a few seconds**: a member reading the room by then
  is not told, and a muted room tells nobody.

## Invitations

A project invitation is mailed to the address invited, with its one-time
link. It also reaches the bell when the address already has an account; the
bell links to your **Invitations** page, and accepting the invitation marks
its message read.

## Project events

Everything a project tells you about is a **project event**: something that
happened, recorded once, with what it is about. You are told about an event
only if you, or a manager, chose to be; no event is subscribed to by default,
your mentions and **Your agent account ran out of credit** aside. Lore
subscribes you to that one, in the app and by email, the first time it concerns
you. **Pause** it and it stays paused; **Stop** it and Lore subscribes you again
the next time an account runs out. Events you are not subscribed to are still
recorded, and an agent can read the recent ones (see
[From an agent](#from-an-agent)).

| Resource  | Events                                                                                                                                                                                                                 | Needs                                                    |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Mentions  | You are mentioned                                                                                                                                                                                                      | none                                                     |
| Quests    | Quest created, Quest accepted or assigned, Quest put on hold, Quest status changed, Quest completed                                                                                                                    | Plan                                                     |
| Quests    | Quest reminder due                                                                                                                                                                                                     | Plan, with **Reminders**                                 |
| Epics     | Epic created, Epic marked ready, Epic completed                                                                                                                                                                        | Plan, with **Epics**                                     |
| Quests    | Workflow run failed on the default branch                                                                                                                                                                              | Plan, with [GitHub](/lore/docs/project-github) connected |
| Releases  | Release published                                                                                                                                                                                                      | Plan, with **Releases**                                  |
| Feedback  | New feedback, Feedback commented, Feedback trusted                                                                                                                                                                     | Plan, with **Feedback**                                  |
| Use cases | Use case validation requested                                                                                                                                                                                          | Plan, with **Requirements**                              |
| Apps      | Deploy failed, Deploy succeeded                                                                                                                                                                                        | Ship, with **Deploy apps**                               |
| Apps      | Artifact pushed                                                                                                                                                                                                        | Ship                                                     |
| Monitors  | Monitor down, Monitor recovered                                                                                                                                                                                        | Ship, with **Monitor apps**                              |
| Hosts     | Machine offline, Machine back online, Machine past its time to live, Watched unit failed on a machine, Watched unit recovered on a machine, Machine over a resource threshold, Machine back under a resource threshold | none                                                     |
| Accounts  | Account added, Account revoked, Account deleted, Account stopped working, Your agent account ran out of credit                                                                                                         | none                                                     |
| Quality   | Coverage under its threshold                                                                                                                                                                                           | Reports, with **Quality**                                |
| Errors    | Open errors over their threshold                                                                                                                                                                                       | Ship                                                     |
| Errors    | Error trusted                                                                                                                                                                                                          | Ship, with **Track apps**                                |
| Jobs      | Agent job succeeded, Agent job failed, Agent job cancelled                                                                                                                                                             | Prompts                                                  |
| Prompts   | Prompt disabled, Prompt ceiling reached                                                                                                                                                                                | Prompts                                                  |

An event whose capability or option is off in the project shows as
**Unavailable**, with the switch that turns it on. Deploy, monitor, machine
and agent job events can be narrowed to one app, one monitor, one machine or
one prompt, in the form, or left on **Any**. So **Agent job failed** only for
**Dependency update** tells you the night that run fails, and no other.

The message is fixed: Lore writes it from the event, in the recipient's
language, with a link to what it is about. It cannot be edited.

### The bell on a page

The quickest way to subscribe is the bell on the page concerned: a monitor,
the Apps list, the Releases list, the Feedback inbox. A click opens its dialog,
and nothing is subscribed until you confirm. It chooses how (in the app, on
your phone, by email, or several) and, for a bell over several events, which
ones. The bell then reads **You are notified**, or **You are notified of part
of it** when you kept only some events. Clicked again, the same dialog changes
it, or stops it: clear every channel (or every event) and confirm with **Turn
off**.

The bell on **Apps** covers outages, recoveries, failed deploys and successful
deploys, of what the project has turned on; it starts from outages and failed
deploys. The Feedback bell also asks whose feedback to tell you about.

![A monitor's bell, opened again: how, and of what](/screenshots/lore/notifications-bell-light.png)

A bell is a shortcut to the same subscriptions **Settings ▸ Notifications**
lists: what you set with one shows on the other.

### One job, once

To be told of a single agent job rather than of every one, open **Jobs** in the
footer status bar and right-click the job, or press the bell at the end of its
row: **Notify me when it's done**. A dialog picks how, the inbox by default,
your phone, email, and the project's channels if you may manage its notifications. You are
told once, however the job ends, and nothing is left to turn off. A job Lore
continues on its own tells you at the end of its last attempt. Press the bell
again before the end to change your mind.

This one rings: the inbox message plays the notification sound, once even with
several tabs open. It is not listed under **Settings ▸ Notifications**.

## Settings ▸ Notifications

The **Notifications** tab is a table of who is notified of what in the
project: one row per subscription, with its **Event**, the **Member** (or
channel) told, its filter under **Only for**, the **Channel** and its
**Status**. Every project-event email's footer links to this page filtered on
your own subscriptions. The rows are grouped
by resource; the picker beside the search groups them by recipient instead,
or not at all. The counters above the table (**Mine**, **Paused**) are quick
filters, and the filter bar narrows the list by resource, recipient, way and
status.

**+** (**Notify someone**) opens a dialog:

- **When**: the event, and its filter where it has one. An event the project
  cannot emit is listed as **Unavailable**, with the switch that turns it on.
- **Notify**: **Me**, another member, or one of the project's channels.
- For a member, **Inbox**, **Push** (on their phone, from
  [the mobile app](/lore/docs/start-mobile-app)) and **Email**, one or several.

From the command line or an agent, a member's subscription can also skip the
events that member caused, such as a report they filed themselves:
`--not-mine` on `lore subscription set`, `not_mine` on `subscription_set`. And
any subscription can skip the events a project member caused, so only outside
reporters' feedback is told: `--not-members`, `not_members`. The feedback
inbox's bell offers both.

Each row's menu has **Edit**, which changes how its member is told, **Pause**
(then **Resume**) and **Stop**. The last two act on a selection of rows too. A paused subscription keeps its place and sends
nothing until it is resumed.

![Settings > Notifications, listing who is notified of what](/screenshots/lore/notifications-light.png)

### Who can notify whom

| Permission                                             | What it allows                                                    |
| ------------------------------------------------------ | ----------------------------------------------------------------- |
| See who is notified of what                            | Read the whole list, not only your own subscriptions.             |
| Notify other members and manage the project's channels | Subscribe any member, add and edit channels, subscribe a channel. |

Without either, a member sees only their own subscriptions and changes only
those. Either way, a member is told about an event only while they still
belong to the project and hold the permission to read what it is about: a
member who cannot see the project's machines receives no machine event, even
if a manager subscribed them. Nothing is refused at the time; the message is
simply not sent.

![Notifying another member: the form with a member picked under Notify](/screenshots/lore/notifications-member-light.png)

## Channels

The **Channels** tab, next to **Notifications**, lists where messages can go.

| Kind    | Where it goes                                                   |
| ------- | --------------------------------------------------------------- |
| Inbox   | The recipient's inbox in Lore. Built in.                        |
| Email   | The recipient's address. Built in.                              |
| Phone   | The phones the recipient signed in on. Built in.                |
| Discord | A Discord channel, through a Discord webhook URL.               |
| Webhook | A URL of yours, which Lore calls with the event.                |
| Room    | An open room of the project's chat, where Lore posts the event. |

Inbox and Email belong to each member and need no setup. **Phone** is a push
notification from the Lore app for iOS and Android: it reaches every phone you
are signed in on, a tap opens what it is about, and signing out of a phone
stops it there. With no phone signed in, nothing is sent and nothing fails. Discord and webhook
channels belong to the project: whoever may manage the project's channels adds
them with **+** (**Add a channel**), which opens a dialog, and subscribing one sends
every matching event there, whoever reads it. Lore checks a Discord URL with a
test message, then never shows it again; **Rename or replace URL**, in the
row's menu, changes it. Deleting a channel deletes the subscriptions that use
it.

A **Room** channel takes a room instead of a URL and a name: Lore posts each
event there as a message of its own, for everyone in the room to read. The
channel is named after its room, **Room #general**, and follows it when the
room is renamed. Only open rooms are offered. Once its room is archived, the
channel receives nothing and reads **Room archived**.

![The Channels tab, with a webhook channel](/screenshots/lore/notifications-channels-light.png)

### Webhooks

A webhook channel calls its URL with one `POST` per event, signed with the
[Standard Webhooks](https://www.standardwebhooks.com) scheme, and retries a
call that fails. Private and loopback addresses are refused.

The body is JSON:

```json
{
  "id": "01937c4e-7b1a-7c2e-9f4d-2b6f1d8a9e01",
  "type": "deploy.failed",
  "timestamp": "2026-11-18T10:00:00.000Z",
  "data": {
    "project": { "id": 7, "title": "Acme" },
    "subject": {
      "kind": "deployment",
      "id": "01937c4e-5d2f-7b10-8c3a-6e4f0a1b2c3d"
    },
    "fields": {
      "project": "Acme",
      "title": "web",
      "app": "web",
      "env": "production",
      "tag": "v1.4.0",
      "reason": "Health check failed",
      "url": "/acme/apps/web/production/deploy"
    },
    "url": "https://lore.example.app/acme/apps/web/production/deploy"
  }
}
```

- `id` is the event's own id. It does not change across retries, so a receiver
  that has seen it can ignore the call.
- `type` is the event's name, as the table above lists them in Lore: for
  example `release.published`, `monitor.down`, `machine.offline`.
- `data.fields` holds what the event says about its subject; which fields an
  event carries is listed by `lore event catalog`.

Three headers come with every call: `webhook-id` (the body's `id`),
`webhook-timestamp` (seconds since the epoch) and `webhook-signature`.

When the channel is created, Lore shows its **signing secret** once: a value
starting with `whsec_`. To check a call, take the base64 part after
`whsec_`, decode it, and compute an HMAC-SHA256 with it over
`<webhook-id>.<webhook-timestamp>.<raw body>`. Its base64 must equal one of the
space-separated `v1,<signature>` entries of `webhook-signature`. Refuse a
timestamp more than a few minutes old, so a recorded call cannot be replayed.

```js
import { createHmac, timingSafeEqual } from "node:crypto";

function verify(secret, headers, rawBody) {
  const key = Buffer.from(secret.replace(/^whsec_/, ""), "base64");
  const signed = `${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${rawBody}`;
  const expected = createHmac("sha256", key).update(signed).digest();
  const age = Math.abs(
    Date.now() / 1000 - Number(headers["webhook-timestamp"]),
  );
  if (age > 300) return false;
  return headers["webhook-signature"].split(" ").some((entry) => {
    const given = Buffer.from(entry.replace(/^v1,/, ""), "base64");
    return given.length === expected.length && timingSafeEqual(given, expected);
  });
}
```

Any Standard Webhooks library does the same check. **New secret** gives the
channel a new signing secret; the previous one keeps signing for 24 hours, so
the receiver can switch without missing a call.

## Quest reminders

With **Reminders** on (**Settings ▸ Quests**), whoever holds a quest
can ask for a daily, weekly or monthly nudge on it, from the quest's
**Reminder** panel. Lore checks every hour, at the top of the hour, and sends
each reminder due once, to the quest's assignee, in the app and by email
(as their own preferences allow). Only the assignee sets a reminder on their
own quest, started or still To do, so it is the one message besides your account's own that reaches
you with no subscription: you asked for it. It is cleared when the quest
changes hands or is completed. A quest of an epic still in draft is not
reminded.
Turning **Reminders** off stops them without clearing them: they resume when
it comes back on.

A reminder is also a project event, **Quest reminder due**, so a channel can
be told about it too.

## Thresholds

These events fire when a number crosses a line you set:

- **Coverage under its threshold**: set on **Settings ▸ General ▸ Reports**. It is checked
  when a push on `main` reports its coverage.
- **Open errors over their threshold**: set on **Settings ▸ Quests ▸
  Feedback**, under **Errors**. It is checked every hour.
- **Machine over a resource threshold** and **Machine back under a resource
  threshold**: set per machine, on its page's **Settings** tab, under
  **Resource alerts** (disk and memory, in percent). They are checked at each
  reading the machine sends, and the second fires once the reading falls more
  than 5 points under the line.

Each fires once when the line is crossed, and again only after the value has
come back to the right side of it. An empty threshold means no alert. Who is
told is set like any other event, on **Settings ▸ Notifications**.

## What Lore does not do

Lore tells people and systems that something happened. A subscription runs
nothing for you:

- no schedule ("every Monday at nine"), apart from quest reminders;
- no condition ("only if the release has more than ten quests");
- no action on quests, folios or anything else in Lore;
- no message of your own: the text is the event's.

For any of those, react to the event where you have the tools to:

- **A prompt's trigger** runs a prompt on one of your Agent hosts on an
  event or a schedule: a triage of each new report, the work of each new
  quest. See [Prompts](/lore/docs/agents-prompts#triggers-runs-that-start-on-their-own).
- **A scheduled agent session** connected over MCP reads the project, decides,
  and writes back: a weekly digest, a triage pass, a folio kept up to date.
  See [Connecting an agent](/lore/docs/agents-connecting).
- **A webhook channel** hands each event to your own code, which can do
  anything with it.

## Turning messages off

Open your account and choose **Notifications**. The preferences there apply to
you in every project.

- **Email** turns off everything that would be mailed to you, except the
  security mail your account depends on, such as sign-in codes and password
  resets.
- **Inbox** has no switch: the inbox is always on.
- **Notification sound** plays a short chime when a chat message mentions you
  or a direct message arrives, unless you are reading that room or muted it,
  and when a job you asked to be notified of is done.
  It belongs to the browser rather than to your account: turn it off on one
  computer and the others still chime. A browser plays no sound before you
  have clicked or typed in the page once.
- **Kinds of message** are switches that apply to every channel at once.
  Sign-in codes and password resets are not listed, and stay on whatever you
  mute here.

| Kind                  | What it covers                                                                  |
| --------------------- | ------------------------------------------------------------------------------- |
| Project notifications | Project events you, or a manager, chose to be notified of, your mentions too.   |
| Project invitations   | A project invites you, in the bell only: the email stays under Quest reminders. |
| Quest reminders       | Reminders about a quest you accepted, and project invitations.                  |

To stop one project's notifications rather than a kind, pause or stop the
subscription on that project's **Settings ▸ Notifications**.

Only you can change these: signed in, or with `lore notifications set` after
`lore login`. An API key or a connected app cannot.

## From an agent

An agent reaches a person through a comment that names them:
`quest_comment_add`, `feedback_comment_add`, or the `reason` of `quest_hold`.
The member is told as their own mention subscription says, in the app and on
their phone by default. Use it when you need that person, not to address the room. `inbox_list` and
`inbox_read` read and clear the inbox of the account the agent works as.

For project events, `event_catalog` lists them with their fields,
`event_list` reads the recent ones, and `subscription_list` and
`subscription_set` say and change who is notified of what. `channel_update`
renames a channel and `channel_delete` removes one, `threshold_get` and
`threshold_set` read and change the thresholds, and `quest_reminder_set` sets
your reminder on a quest. See [MCP tools](/lore/docs/reference-mcp-tools).

## From the command line

Everything on this page has a command: `lore event`, `lore subscription`,
`lore channel`, `lore threshold`, `lore quest reminder set`, `lore inbox` and
`lore notifications get`. A channel's URL is read from stdin, never typed on
the command line:

```bash
echo "$WEBHOOK_URL" | lore channel add --kind webhook --name ci-alerts --url-stdin
lore channel add --kind chat --room <room-id>
```

A webhook's signing secret is printed once, by `lore channel add` and `lore
channel rotate`. A channel's URL and secret never go through an agent's tool,
so a credential stays out of a model's context. `lore notifications get` and
`lore notifications set` read and change your own preferences, with the
account `lore login` signed in; an API key is refused. See
[CLI](/lore/docs/reference-cli).

## Next

- [Members](/lore/docs/project-members): invitations and who is in a project.
- [Feedback](/lore/docs/plan-feedback): the reports and answers behind
  several of these messages.
- [Healthchecks](/lore/docs/ship-healthchecks): monitors, and their bell.
- [Machines](/lore/docs/project-hosts): machines, and their alerts.
