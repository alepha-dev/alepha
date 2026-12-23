# Accounts

An account is a credential Lore holds for a project at an outside provider:
a Cloudflare API token, a Claude subscription token or API key, a GitHub
token for Copilot. Lore keeps it sealed, uses it for the work it was added
for, and never shows it back: after you save it, Lore shows its last
characters only.

A project's accounts are on **Settings ▸ Accounts**:
the ones it is the home of, and the ones other projects lend it. A
[machine](/lore/docs/project-hosts) is a server; an account is a credential.
A job runs on a machine and signs in with an account, and a copy of an app
deploys to a machine or through an account.

## Providers and capabilities

Each account comes from one **provider** and serves one or more
**capabilities**, the kinds of work it is used for:

| Provider       | What you paste                                                | Capabilities        |
| -------------- | ------------------------------------------------------------- | ------------------- |
| **Cloudflare** | An API token, with the Cloudflare account id it is limited to | `deploy`, `ingress` |
| **Claude**     | A subscription token or an Anthropic API key                  | `agent`             |
| **Copilot**    | A fine-grained GitHub token with the Copilot permission       | `agent`             |
| **GitHub**     | Nothing: created by installing the GitHub App from Lore       | `code`              |
| **GitLab**     | An access token, with the GitLab address it belongs to        | `code`              |

| Capability  | What it is for                                                                                                      |
| ----------- | ------------------------------------------------------------------------------------------------------------------- |
| **agent**   | Signing in the agent CLI of an [agent job](/lore/docs/agents-jobs) or a [bot](/lore/docs/project-bots).             |
| **deploy**  | Deploying a copy of an app as a Cloudflare Worker (see [Deploying](/lore/docs/ship-deploying)).                     |
| **ingress** | The Cloudflare tunnel of a machine's [ingress](/lore/docs/project-hosts#ingress).                                   |
| **code**    | Reaching the repository the project is connected to, on GitHub (see [GitHub](/lore/docs/project-github)) or GitLab. |

A Cloudflare account may serve both of its capabilities, or one: a token for
`ingress` only needs no Workers permission at all.

A **GitHub** account is one installation of the instance's GitHub App, and
holds no token: Lore mints a short-lived one for each job, for the
connected repository alone. It is never added by hand, since naming an
installation proves nothing: installing the App from **Settings ▸ Accounts ▸
Add an account** creates it once GitHub confirms you reach the installation.
Its installation never changes.

A **GitLab** account is an access token of one GitLab: gitlab.com, or your
own at its `https://` address (a path such as `https://git.example.com/gitlab`
is kept). Its address never changes. Jobs clone and push with the token
itself, and Lore asks for it again within the hour, so a revoked or unlent
account stops there. See [The GitLab token](#the-gitlab-token).

**Antigravity** has no account. It signs in on the Agent host itself, with a
personal Google subscription, and appears beside the accounts as
**Antigravity (host)**. See [Host sign-ins](/lore/docs/agents-jobs#host-sign-ins).

**Codex** has no account either. It signs in on the Agent host with a ChatGPT
subscription and appears as **Codex (host)**. Codex rewrites its login as it
refreshes it, so a copy kept in Lore would stop working.

## Adding an account

1. Open **Settings ▸ Accounts** and click **+** (**Add an account**).
2. Pick the **Provider** and give the account a **Name**, such as
   `cf-production` or `team-max`. It is unique inside its home project.
3. Fill in what the provider asks:
   - **Cloudflare**: tick the **Capabilities** the account serves, then the
     **Cloudflare account id**. **Mint a token for these capabilities** opens
     Cloudflare's token form with exactly the permissions those capabilities
     need.
   - **Claude**: pick the **Kind**. A **Subscription** token comes from
     `claude setup-token`; an **API key** is an Anthropic key.
   - **Copilot**: a fine-grained GitHub token with the Copilot permission. A
     classic `ghp_` token does not sign Copilot in.
4. Paste the secret and click **Add**.

Lore checks a Cloudflare token with Cloudflare as it saves it, and a Claude
API key with Anthropic. A Cloudflare token that fails a check is still saved,
as **Invalid** with the reason, and serves nothing until it passes: fix the
token at Cloudflare and use **Verify again**, or paste a new one with
**Rotate the secret**. A Claude API key that Anthropic refuses is saved as
**Invalid** too, with Anthropic's message, so you see it before a job fails on
it. Adding it again under the same name is refused, since the name is taken.
A Claude subscription token and a Copilot token are not checked when you save
them: a wrong one fails the first job that signs in with it. The dialog also shows the `lore account create` command that does the same from a
terminal, without pasting the secret into a browser.

### The Cloudflare token

Create a **Custom token** limited to the one Cloudflare account, with the
permissions of the capabilities the Lore account serves:

| Permission             | Scope   | Access | Needed for             |
| ---------------------- | ------- | ------ | ---------------------- |
| **Account Settings**   | Account | Read   | `deploy` and `ingress` |
| **Workers Scripts**    | Account | Edit   | `deploy`               |
| **D1**                 | Account | Edit   | `deploy`               |
| **Workers KV Storage** | Account | Edit   | `deploy`               |
| **Workers R2 Storage** | Account | Edit   | `deploy`               |
| **Queues**             | Account | Edit   | `deploy`               |
| **Cloudflare Tunnel**  | Account | Edit   | `ingress`              |
| **Notifications**      | Account | Edit   | `ingress`              |
| **DNS**                | Zone    | Edit   | `ingress` (see below)  |

Lore writes no DNS record for a machine's tunnel, so the DNS permission is not
needed.

⚠️ The token form opens on **All accounts**. Narrow **Account Resources** to
the one account before you create the token.

Both kinds of Cloudflare token work: a user token (`cfut_`) and an
account-owned token (`cfat_`), which belongs to a team account and survives
the person who made it leaving. Everything else about the token, how to make
one by hand and what each error means, is in
[The Cloudflare token](/lore/docs/ship-cloudflare-token).

### The GitLab token

Prefer a **project access token**, made in the GitLab project under
**Settings ▸ Access tokens**:

| Setting    | Value                                                                  |
| ---------- | ---------------------------------------------------------------------- |
| **Role**   | **Developer** at least, so jobs may push their branch                  |
| **Scopes** | `api`: Lore lists projects, reads members and writes its webhook       |
| **Expiry** | Your choice: Lore reads it, and stops using the account once it passes |

A token with only `read_repository` and `write_repository` is saved as
**Invalid** and serves nothing until it is rotated: Git over https alone
cannot list projects or read merge requests. Writing the webhook
takes the **Maintainer** role; with **Developer**, Lore hands you the webhook's
address and secret once, to add under the project's **Settings ▸ Webhooks**
yourself.

⚠️ A **group** or **personal** access token reaches every project it can see,
not one. Lending such an account lends all of them: whoever borrows it can
connect, clone and push any project the token reaches.

⚠️ An agent job receives the token itself, not a short-lived one made for it.
Unlending or revoking the account in Lore takes nothing back from a job that
already ran: the token stays valid at GitLab until it expires or is revoked
there. Give it the shortest expiry your team can live with.

A GitLab older than 15.5 cannot tell Lore a token's scopes. Lore then saves
the account as **Active**, says the scopes are unverified, and a missing scope
shows on the first connect or job.

## Status

Each account shows a status, and Lore keeps it current:

| Status            | What it means                                                                                                    |
| ----------------- | ---------------------------------------------------------------------------------------------------------------- |
| **Active**        | The last check passed.                                                                                           |
| **Invalid**       | The provider refused the secret, or it lacks a permission one of its capabilities needs. The message says which. |
| **Inconclusive**  | The provider could not be reached, or cannot say: nothing is known to be wrong, and the next check tries again.  |
| **Revoked**       | Revoked in Lore. Nothing uses it any more.                                                                       |
| **Out of credit** | An agent account whose provider stopped a job for want of credit. See below.                                     |

Cloudflare accounts and Claude API keys are checked with their provider. A Cloudflare token
with an expiry shows it under **Expires**. Lore checks every Cloudflare
account again each night, so a token revoked or narrowed at Cloudflare shows
within a day. **Verify again**, in the account's menu, checks it now.

An account that worked and is found **Invalid** rings the bell of its home
project, once, for whoever subscribed to **Account stopped working** on
**Settings ▸ Notifications**. Adding, revoking and deleting an account are
events there too, for every provider: **Account added**, **Account
revoked**, **Account deleted**.

The **Status** column holds this badge alone, on every row: a host's own
sign-in of an agent reads **Signed in** or **Signed out**. Quota bars have a
**Quota** column of their own, empty for an account with none.

### An agent account out of credit

When the provider stops a job because the account has no credit left
("Credit balance is too low"), the job ends with that reason, and the
account reads **Out of credit**, its tooltip saying why and when Lore tries
it again. From then on:

- A run you start on it, from the page, the CLI or an agent, is refused at
  once with that reason.
- A run a trigger or a schedule starts takes another agent account of the
  same agent that the project can use, or waits until this one works again.
- A job it stopped with work left (a quest in progress) is resumed on its branch, in its workspace, once the
  account works again. It is resumed once; if it stops again, it waits for
  the next time.
- The member who added the account, and whoever started the job, are told
  once: **Your agent account ran out of credit**, in the inbox and by email.

Lore tries the account again after 30 minutes, then after twice as long
each time it is still empty, up to 12 hours: one waiting run starts and
tells. The account works again as soon as a job of it succeeds, or when you
top it up and choose **Verify again**, which starts everything that waited.

### An agent account's quota

A Claude subscription shows how much of it is spent: its five-hour and weekly
windows, with the same bars as a host sign-in. A Copilot account shows its
**month**: the share of the month's included allowance used, and when it
resets. Spending past the allowance, and any budget set on GitHub, is not
shown. Lore reads a Claude subscription's windows from the account's own
jobs, so they are **as of** the last job that ran with it. It asks GitHub for
a Copilot account's month itself, when you add the account, rotate its token
or verify it again, and every 15 minutes, so it shows before any job runs. A
token GitHub does not answer for shows no bar and still works. A window the provider refused shows
**Limited until** its reset, and jobs that would take the account are refused
until then, with a message naming the account.

## Defaults

An account can be the project's **default** for **agent** and **ingress**,
with **Set as default** in its menu. The default for **agent** is the
account an agent job takes when it names none: a run by hand, on a schedule,
from the CLI or from an agent. Until one is set, the oldest account serving
the capability stands in.

**deploy** has no default: a copy of an app always names its own machine or
account, in its **Settings** tab.

The default for **ingress** is the Cloudflare account a machine's tunnel is
created with when its ingress is set to Cloudflare without naming an account
or giving a tunnel token: the machine then keeps that account. With no
account set as default, the oldest account serving `ingress` stands in.

A host agent set as the project's default, with `lore agent default` (see
[Host sign-ins](/lore/docs/agents-jobs#host-sign-ins)), wins over an account's
mark for **agent**: the mark is hidden while it holds.

## Lending

An account is lent to another project like a machine: **Lend to a project** in
its menu. Lending can be for all of the account's capabilities or only some:
a Cloudflare account may be lent for `ingress` while only its home deploys
through it. Lending hands the secret to the borrower's work, so it needs
`account:lend` in both projects.

Lending a **GitHub** account lends the whole installation, not one
repository: the borrower can connect any repository the App is installed
on. A **GitLab** account lends whatever its token reaches: one project for a
project access token, every project of the group or person otherwise.

The home ends a loan with **Stop lending**; the borrower with **Stop
borrowing**. Ending a loan is refused while the borrower still uses the
account: a copy of an app deploying through it, or a repository connected
through it. Point them elsewhere first.

## Rotating, moving, revoking, deleting

- **Rotate the secret** replaces it with a new one, and checks it. The old
  one stops working in Lore at once.
- **Rename** changes the name.
- **Move to a project** changes its home. Its secret, id and loans stay; the
  new project's members manage it, and the project it leaves stops using it.
- **Revoke** stops the account for good: it stays listed as a record, and
  everything that uses it fails from then on. Revoke the token at its
  provider too.
- **Delete** erases the secret and the account. It is refused while something
  uses it: a copy of an app deploying through it, or a repository connected
  through it.

⚠️ Neither Revoke nor Delete revokes the token at the provider. Go back to
where you created it and delete it there.

## From the terminal

`lore account` does everything the page does. The secret is read from the
terminal without echo, or from standard input when it is piped, and never
from an argument, where the shell history would keep it.

```bash
lore account create cf-production --provider cloudflare --account-id 0123456789abcdef0123456789abcdef --capabilities deploy,ingress
```

```bash
lore account create team-max --provider claude --kind subscription
```

```bash
lore account create acme-gitlab --provider gitlab --base-url https://git.example.com
```

```bash
lore account create github --provider github   # prints the GitHub App's install link
```

```bash
lore account list
```

```bash
lore account default team-max --capability agent
```

```bash
lore account lend cf-production --to docs --capabilities ingress
```

The other verbs are `get`, `update` (rename, change the capabilities),
`rotate`, `verify`, `unlend`, `move`, `revoke` and `delete`.

Agents reach the same through the `account_*` MCP tools, which never carry a
secret: they list, verify, lend and revoke accounts, and there is no tool
that creates one or replaces its secret.

## Permissions

| Permission       | Lets a member                                                     |
| ---------------- | ----------------------------------------------------------------- |
| `account:read`   | see the project's accounts, never their secrets                   |
| `account:manage` | add, verify, rotate, rename, set as default, revoke, delete, move |
| `account:lend`   | lend an account to another project, and end a loan                |

## Next

- [Agent jobs](/lore/docs/agents-jobs): which account a job signs in with.
- [Deploying an app](/lore/docs/ship-deploying): point a copy at a
  Cloudflare account.
- [The Cloudflare token](/lore/docs/ship-cloudflare-token): every permission
  and error.
