# GitLab

Connecting a project to a GitLab repository, on gitlab.com or on your own
GitLab, lets Lore follow its work: the commits and merge requests that name a
quest attach themselves to it, a merge request's state and approval show
beside the quest, and agent jobs clone and push with the project's token.

Lore reaches GitLab through a **GitLab account**: an access token the project
holds, or one another project lends it. See [Accounts](/lore/docs/project-accounts)
for adding one, and [The GitLab token](/lore/docs/project-accounts#the-gitlab-token)
for the token to make.

## Connecting a project

In **Settings ▸ General**, the **Repository** card shows the repository the
project is connected to. Connecting needs the `project:update` permission.

1. Press **Connect through an account**.
2. Pick the GitLab account, then the repository. The list holds the projects
   the token can push to, subgroups included (`group/subgroup/project`).
3. Press **Connect**.

Lore writes a webhook on the GitLab project, with its own address and secret,
for its push and merge request events. Writing a webhook takes the Maintainer
role: with a Developer token, the dialog shows the webhook's **Webhook URL** and
**Secret token** once. Add it by hand in the GitLab project's **Settings ▸
Webhooks**, with **Push events** and **Merge request events** ticked. Lore keeps
only a hash of the secret, so copy it before you close the dialog; connecting
again gives a new one.

A project holds one repository, and a repository belongs to one project.
Disconnecting removes Lore's webhook from GitLab, and keeps the commits and
merge requests already on quests.

## Your own GitLab

A GitLab account names the instance's `https` address, such as
`https://git.example.com`, or `https://git.example.com/gitlab` for one served
under a path. GitLab must reach Lore's public address to deliver its webhooks,
and Lore must reach GitLab's API.

Lore refuses an address on a loopback, private or link-local network
(`127.0.0.1`, `10.0.0.5`, `192.168.1.10`, `169.254.169.254`, `localhost`, an
IPv6 unique-local address), written as such or, where Lore runs on a server
that can resolve names, resolved to one. It checks when the account is
created and before every request it sends, so a name that later resolves to
a private address is refused too, and the account shows as **Invalid**. On
such a server each request connects to the address its check approved, not to
what the name answers a moment later, so a name whose answer changes between
the two never reaches a private address. Where Lore cannot resolve names (on
Cloudflare Workers), the check reads the address as written, and the platform
keeps Lore from private networks. The check is still a guard, not a firewall:
a Lore on a private network also needs that network to keep it from what it
must not reach. A self-hosted Lore whose GitLab sits on its private network
allows it: in **Admin ▸ Parameters**, set `allowPrivateAddresses` to
`true` in `lore.gitlab.network`. It is off by default.

When GitLab answers a call with an error, Lore says which call failed and
with what status, never the text GitLab answered.

A GitLab older than 15.5 cannot tell Lore a token's scopes: the account is
saved as **Active**, says its scopes are unverified, and a missing scope shows
on the first connect or job. When GitLab sends no delivery id, Lore tells a
repeated delivery from its body.

## Lending

A GitLab account is set up once, then lent to the projects that need it (see
[Lending](/lore/docs/project-accounts#lending)). A project access token
reaches one GitLab project, so lending it lends that project alone. A group
or personal access token reaches every project it sees: lending it lends all
of them, to the borrower's agent jobs too.

## Agent jobs

An [agent job](/lore/docs/agents-jobs) of a project connected to GitLab clones
and pushes with the account's token, given for the repository's GitLab only,
and asked for again within the hour: a revoked or unlent account stops there.
The job's commits are authored as the token's own user.

⚠️ The job receives the account's token itself, not a short-lived one made for
it: as its git credential and as `GITLAB_TOKEN`. Unlending or revoking the
account in Lore stops the next request for it, and takes nothing back from a
job that already ran. The token stays valid at GitLab, with everything it
reaches, until it expires or is revoked there. Prefer a project access token,
with the shortest expiry your team can live with.

## What Lore does not do on GitLab yet

- It runs no GitLab CI pipeline from Lore: **Workflows** are GitHub's.
- It does not land a job's merge request: landing is GitHub's.

## From the command line

```bash
lore account create acme-gitlab --provider gitlab --base-url https://git.example.com
lore repo repositories --account acme-gitlab
lore repo connect --account acme-gitlab --repo platform/dept/app
lore repo status
lore repo disconnect
```

## From an agent

The MCP tools `repo_status`, `repo_repositories`, `repo_connect` and
`repo_disconnect` do what the commands above do. An account's token is never
given over MCP: add it in the browser or with `lore account create`.
