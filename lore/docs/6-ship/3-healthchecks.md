# Healthchecks

A healthcheck asks from outside whether something is up: a website, a port, a
TLS certificate, or a scheduled job that should have reported in. It works for
any address, whatever the stack behind it, and needs no sigil.

A monitor belongs to an app: one copy of it, such as `acme` in `production`.
The app needs no deploy and no sigil, so a project that only wants to ping one
API creates an app with that address and turns its monitor on.

Healthchecks are the **Monitor apps** option of the **Ship** capability, off by
default, in **Settings ▸ General ▸ Capabilities**. It works on its own: a project can keep
**Track apps** and **Deploy apps** off and still watch any address, with its
history and its alerts. See [Capabilities](/lore/docs/project-capabilities).

## Where uptime shows

The **Apps** page is the overview: its **Uptime** column shows each copy's
uptime over the last 24 hours and a strip of its recent checks, and a hover
tells more. While its monitor is on, an app has an **Uptime** tab, and its
**Overview** tab shows the monitor in a card that links there.

## Turning a monitor on

1. Open the app's **Settings**, and set its **Address** under **General** if it
   has none: the check requests that address, and the switch stays off
   without it.
2. Under **Monitor**, turn on **Monitor this app**. Lore creates an HTTP(S)
   check on the address with the default settings below.
3. The check's settings are listed under the switch. Choose **Edit** to change
   them: its name, kind-specific options and interval. Alerts are a bell: see
   [Who is alerted](#who-is-alerted).

The check follows the address: change the address and the check requests the
new one. Clearing the address while the monitor is on is refused; turn it off
first. Turning the monitor off pauses it and keeps its history and its
settings; turning it on again resumes the same monitor.

A TCP, certificate or push monitor is created from the command line or by an
agent (see below), on the app it belongs to; the same switch pauses and
resumes it.

| Kind            | Target                                 | Up means                                                                                                           |
| --------------- | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| HTTP(S)         | An `http` or `https` URL               | A `GET` answers a 2xx, or the expected status, and contains the keyword if one is set. A redirect is not followed. |
| TCP port        | `host:port`                            | The connection opens.                                                                                              |
| TLS certificate | `host:port` (the port defaults to 443) | The certificate is valid and further from expiry than the warning.                                                 |
| Push receipt    | None: Lore gives you a URL             | The URL was called within the interval.                                                                            |

A target cannot carry credentials.

⚠️ **TCP and certificate monitors need a Lore on Node or Bun.** They open a
raw socket, which Cloudflare Workers cannot do, so a Lore deployed as a Worker
refuses to create, save or resume one, with a message saying so. HTTP and push
monitors work everywhere. `lore.alepha.app` runs on Bun and a
[self-hosted image](/lore/docs/start-self-hosting) on Node: both run them.

A domain served by a [machine](/lore/docs/project-hosts) of the project's own
with a Caddy ingress needs no certificate monitor: Bay's Caddy obtains and
renews its certificates, the machine reports their expiry, and the
**Certificates** card on the dashboard lists them beside the monitors', on
Workers as on Node. They turn amber 14 days before expiry. A machine lent by
another project is not listed, nor a proxy Bay does not run.

| Setting              | Default | Range                       | What it does                                                                                |
| -------------------- | ------- | --------------------------- | ------------------------------------------------------------------------------------------- |
| Interval             | 60 s    | From 60 s, in whole minutes | How often it is checked. On a push monitor, labelled **Stale after**, the silence allowed.  |
| Timeout              | 10 s    | 1 to 30 s                   | How long a check waits.                                                                     |
| Failures before down | 2       | 1 to 100                    | Consecutive failures that open an outage.                                                   |
| Expected status      | 2xx     | 100 to 599                  | HTTP only.                                                                                  |
| Body keyword         | none    | Up to 1,000 characters      | HTTP only. The response must contain it, and be under 2 MiB.                                |
| Latency budget       | none    | In milliseconds             | HTTP only. Over budget is recorded and shown as **Slow**, and the monitor stays up.         |
| Warn before expiry   | 14 days | 0 to 365 days               | Certificates only. Closer than this counts as a failure.                                    |
| Hold while machine   | off     | 60 to 86,400 s (1,500 s)    | A machine of the project and one of its watched units: failures while it restarts are held. |

## Push monitors

A push monitor watches something that runs on its own schedule, such as a backup
or a cron job. It is the one kind Lore does not call: the job calls Lore.

Creating one (`lore monitor create --kind push`) prints a push token
(`up_...`), **once**. Copy it then. The job calls your Lore's address with it:

```bash
curl -fsS https://lore.alepha.app/uptime/push/up_...
```

Call it when the job succeeds. Each call answers 204 and restarts the clock. If
nothing arrives within the interval, the check fails. Lore looks every minute,
so an interval of 3600 means an hour of allowed silence, not an hourly check.

The URL can do one thing, which is record a receipt for that monitor, and Lore
does not keep it in a readable form. If it leaks or is lost, **Rotate push
URL** in the app's **Settings ▸ Monitor** replaces it, and the old one stops
working.

## From failures to an outage

Lore checks due monitors every minute. A failed check is not yet an outage: the
monitor goes **Down** once **Failures before down** checks fail in a row, and a
single success brings it back **Up**.

A monitor set to **Hold while machine** (`--grace-host`, `--grace-unit` and
`--grace-secs` on the command line) follows one watched unit of a machine:
while that unit starts or stops, for at most the time set, a failed check is
held. It does not count toward **Failures before down** and opens no outage,
so a deploy that restarts the app pages nobody.

| Status  | Meaning                                                           |
| ------- | ----------------------------------------------------------------- |
| Pending | No check has passed yet, and failures are below the threshold.    |
| Up      | The last check passed, or failures since are below the threshold. |
| Slow    | Up, and the last check was over its latency budget.               |
| Down    | An outage is open.                                                |
| Paused  | **Pause** stops the checks. **Resume** starts them again.         |

Pausing a monitor keeps an outage that was already open, and resuming shows it
**Down** again until a check passes.

When an outage opens:

- **An incident** is recorded, with its cause and start. It closes when the
  monitor recovers.
- **An error** named `UptimeOutage` appears in the project's
  [Errors](/lore/docs/ship-errors) inbox, one per monitor, with the
  monitor, the target and the failure. It is resolved by itself on recovery, and
  the next outage opens it again; once forwarded to a quest it stays with it. The inbox stays reachable while it is open,
  even with no sigil in the project. It follows the retention of any open error,
  so an outage that outlasts that window loses it.
- **A project event** is recorded, **Monitor down**, and **Monitor
  recovered** on recovery: whoever is subscribed to it is told.
- **The project's Activity page** records it: **Down** with the failure, then
  **Up** with how long the outage lasted. Pick **Monitor** in its resource
  filter to see only these.

One outage means one pair of events, however long it lasts. There is no
reminder while a monitor stays down.

### Who is alerted

Nobody, until someone asks. One click on the bell on a monitor's page
subscribes you, in the app, to its outages and its recoveries; clicked again,
its dialog adds email, leaves either one out, or stops it. The bell on **Apps** does the same for every monitor of
the project. **Settings ▸ Notifications** lists these subscriptions, and is
where a manager notifies someone else or a Discord or webhook channel: see
[Notifications](/lore/docs/project-notifications).

## Reading a monitor

An app's **Uptime** tab shows its monitor, over the **Window** you pick (24
hours, 7 days or 30 days). It reads and watches; the check is changed in the
app's settings.

- **Uptime** over 24 hours, 7 days and 30 days, from hourly totals.
- **Mean latency**, over successful checks only. A gap means no successful
  sample, never zero.
- **Recent checks**: the last 50, each with its result.
- **Incident history**: the latest 100, with exact durations.
- The certificate's expiry, where one was seen.

Lore keeps the newest 100 individual checks per monitor, and hourly totals for
the charts. Where those totals are sampled, the page says the numbers are
estimated.

## Changing and deleting

The app's **Settings ▸ Monitor** turns a monitor off and on, and has
**Edit**, and **Rotate push URL** for a push monitor. Turning it off hides the
**Uptime** tab and the Overview card, and keeps the monitor and its history.

Deleting a monitor (`lore monitor delete`, or `monitor_delete` from an agent)
removes it, its checks and its incidents. The hourly totals are kept, and an
error still open stays for you to resolve. Deleting an app deletes its
monitor.

Reading monitors needs the `app:read` permission, which the default Member rank
holds. Creating, editing, pausing and deleting them needs `app:manage`, which
the owner holds and a [rank](/lore/docs/project-members) can be given.

With the **Monitor apps** option off, no check runs, every push is refused and
monitors cannot be changed, but nothing is deleted.

## From an agent

Monitors have a `lore monitor` command and `monitor_*` MCP tools, with the
same permissions as the page:

```bash
lore monitor list --window 7d
lore monitor create --app acme --env production --name Website --kind http
lore monitor pause <id>
```

`monitor_list` and `monitor_get` read status, uptime and incidents, and name
the app each monitor belongs to; `monitor_create`, `monitor_update`,
`monitor_pause`, `monitor_resume` and `monitor_delete` change them. Creating
takes the app and its environment, and an HTTP monitor checks the app's
address unless given a target. See [The lore CLI](/lore/docs/reference-cli#monitors)
and [MCP tools](/lore/docs/reference-mcp-tools#uptime).

An outage also reaches an agent as an error: `error_list` shows it under the
name `UptimeOutage`.

## Next

- [Errors](/lore/docs/ship-errors): the inbox an outage lands in.
- [Notifications](/lore/docs/project-notifications)
- [Apps and instances](/lore/docs/ship-instances)
