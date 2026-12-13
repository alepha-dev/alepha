# The Cloudflare token

To deploy to a Cloudflare account, or to open a Bay host's front door through
it, Lore needs an API token that you create at Cloudflare and paste into the
form that adds a Cloudflare [account](/lore/docs/project-accounts), beside the
account id. This page says which token to create.

## What to create

A **Custom token** limited to the one Cloudflare account. Which permissions
depend on the capabilities the Lore account serves: `deploy` needs the first
six rows, `ingress` the first row and the last two, and both need all eight.

| Permission             | Access | What it is for                                             |
| ---------------------- | ------ | ---------------------------------------------------------- |
| **Account Settings**   | Read   | Proving the token can see the account you named.           |
| **Workers Scripts**    | Edit   | Uploading the Worker, and attaching it to a custom domain. |
| **D1**                 | Edit   | The database, when the app has one.                        |
| **Workers KV Storage** | Edit   | Key-value namespaces.                                      |
| **Workers R2 Storage** | Edit   | Object storage, for uploads and artifacts.                 |
| **Queues**             | Edit   | Background jobs.                                           |
| **Cloudflare Tunnel**  | Edit   | The tunnel a Bay host's front door runs.                   |
| **Notifications**      | Edit   | The alert that says a front door's tunnel is down.         |

Lore refuses a token missing one its capabilities need, and does not ask for
the others: an `ingress`-only token needs no Workers permission. All eight are
**Account** permissions.

`ingress` needs one **Zone** permission too, for a Bay host's front door:

| Permission | Access | What it is for                                                             |
| ---------- | ------ | -------------------------------------------------------------------------- |
| **DNS**    | Edit   | The records that send a domain to the front door's tunnel, and back again. |

Under **Zone Resources**, include the zones whose domains a front door serves.
Lore cannot check a zone permission when you save, since it does not know the
zones yet: it checks it for each zone when a front door takes a domain over,
and the host page names a zone the token cannot edit.

A copy that runs on **Postgres** (its `DATABASE_URL` names a Postgres server)
also needs **Hyperdrive**, Edit. Lore does not check it when you save, since
most copies never use it: without it, the deploy stops at its Hyperdrive
step with Cloudflare's "Authentication error". Add it to the token at
Cloudflare; the account needs no change.

The quickest way:

1. Open Cloudflare's token form with the permissions already added:
   [Open the Custom token form with the permissions added](https://dash.cloudflare.com/profile/api-tokens?permissionGroupKeys=%5B%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22queues%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22argotunnel%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22notification%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%5D&accountId=*&zoneId=all&name=lore-deploy).
   The link above asks for all nine. Lore's own link, under the token field
   as **Mint a token for these capabilities**, asks only for those of the
   capabilities you ticked.
2. Under **Account Resources**, choose **Include** and pick the one account
   the Lore account names.
3. **Continue to summary**, then **Create Token**.
4. Copy the token. Cloudflare shows it once.
5. Back in Lore, paste it into **Cloudflare API token**, with the
   [account id](#the-account-id) in **Cloudflare account id**.

⚠️ **The link does not choose the account for you.** It opens on **All
accounts**. Narrow **Account Resources** to the one account before you create
the token: a deploy token should reach the account it deploys to and no other.

⚠️ **Do not start from the "Edit Cloudflare Workers" template.** It is the one
most people reach for, and it is wrong in both directions. It covers **four**
of the eight (Account Settings, Workers Scripts, KV and R2) and misses **D1
and Queues**, so Lore refuses a token made from it for `deploy`. It also grants **nine things a
Lore deploy never uses**: Cloudflare Pages, Containers, Workers Observability,
Workers Builds Configuration, Workers Agents Configuration, Workers Tail, User
Details, Memberships, and a Zone-level Workers Routes.

⚠️ **Edit and Write are the same permission.** Cloudflare's dashboard says
**Edit** where its API documentation says **Write**. This page uses the
dashboard's wording, because that is the screen you are looking at.

## The account id

On the Cloudflare dashboard's account overview page, in the right-hand column,
labelled **Account ID**. It is 32 hexadecimal characters.

A token that is valid but cannot read the account you named gets a message of
its own, which names both causes: a wrong account id, or a token without
Account Settings. Check the id you pasted first.

## Creating the token by hand

For anyone who would rather see each step, or whose dashboard ignores the
prefilled link:

1. Open the Cloudflare dashboard and click your **profile icon**, top right.
2. **API Tokens**.
3. **Create Token**.
4. Scroll past the templates to **Custom token** and click **Get started**.
5. Give it a name you will recognise in six months, such as `lore-deploy`.
6. Add the permissions from the tables above.
7. Under **Account Resources**, choose **Include** and pick the one account
   the Lore account will name, not "All accounts".
8. **TTL** and **Client IP Address Filtering** are optional. If you set an
   expiry, Lore shows it on the account and checks the token again every night,
   so you find out it lapsed before a deploy does.
9. **Continue to summary**, then **Create Token**.
10. Copy the token. Cloudflare shows it once.

## A token for a team account

Cloudflare issues two kinds of token, and Lore accepts both:

| Kind                    | Prefix  | When                                                                                               |
| ----------------------- | ------- | -------------------------------------------------------------------------------------------------- |
| **User token**          | `cfut_` | A personal Cloudflare account, or an account only you administer.                                  |
| **Account-owned token** | `cfat_` | A team account. It belongs to the account rather than to you, so it survives you leaving the team. |

Older tokens are 40 characters with no prefix at all. Those still work.

The steps above create a user token. For a shared account, prefer the
account-owned kind: it keeps working when the person who set it up has left.
It takes the same permissions, from a different starting point:

1. In the dashboard, select the **account**, then **Manage Account**.
2. **Account API Tokens**.
3. **Create Token**, then **Custom token**.
4. Continue from step 5 of the list above.

Or open the form with the permissions already added:

[Open the account-owned Custom token form with the permissions added](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22account_settings%22%2C%22type%22%3A%22read%22%7D%2C%7B%22key%22%3A%22workers_scripts%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22d1%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_kv_storage%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22workers_r2%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22queues%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22argotunnel%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22notification%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22dns%22%2C%22type%22%3A%22edit%22%7D%5D&name=lore-deploy)

That link names no account: the dashboard works out which one, so check the
account on the form here too.

Creating an account-owned token needs **Super Administrator** on that account.
Without it the **Create Token** button is not there: ask whoever administers
the account.

## When you save

Lore checks the token with Cloudflare as it saves the account.

- **Every check passes.** The account is created in the project, ready for
  the capabilities it serves.
- **One fails.** The account is saved as **Invalid**, with the message
  naming the missing permission, and serves nothing. Widen the token at
  Cloudflare and use **Verify again**, or create a better one and use
  **Rotate the secret**. Adding it again under the same name is refused,
  since the name is taken.
- **Cloudflare cannot be reached.** The account is saved as
  **Inconclusive**, and the next check tries again. It is not marked
  invalid: an outage says nothing about your token.

| What Lore says                                                                                                                                 | What to do                                                                   |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Cloudflare did not accept this token                                                                                                           | Cloudflare does not recognise it. Paste it again: a cut-off paste does this. |
| This Cloudflare token has expired                                                                                                              | Its TTL has passed. Create a new one.                                        |
| This Cloudflare token is disabled; enable it at Cloudflare or mint a new one                                                                   | It was revoked or switched off at Cloudflare.                                |
| This Cloudflare token is not valid before _date_                                                                                               | Its start date is still in the future.                                       |
| Lore could not read Cloudflare account _id_ with this token. Either the account id is wrong, or the token is missing "Account Settings: Read". | Check the account id first, then the permission.                             |
| This token cannot reach Workers on this account. Add "Workers Scripts: Edit" to it and try again.                                              | Add **Workers Scripts**, Edit.                                               |
| This token cannot reach D1 on this account. Add "D1: Edit" to it and try again.                                                                | Add **D1**, Edit.                                                            |
| This token cannot reach Workers KV on this account. Add "Workers KV Storage: Edit" to it and try again.                                        | Add **Workers KV Storage**, Edit.                                            |
| This token cannot reach Workers R2 on this account. Add "Workers R2 Storage: Edit" to it and try again.                                        | Add **Workers R2 Storage**, Edit.                                            |
| This token cannot reach Queues on this account. Add "Queues: Edit" to it and try again.                                                        | Add **Queues**, Edit.                                                        |
| This token cannot reach Cloudflare Tunnel on this account. Add "Cloudflare Tunnel: Edit" to it and try again.                                  | Add **Cloudflare Tunnel**, Edit.                                             |
| This token cannot reach Notifications on this account. Add "Notifications: Edit" to it and try again.                                          | Add **Notifications**, Edit.                                                 |
| Cloudflare could not be reached, try again                                                                                                     | Try again. Nothing was recorded either way.                                  |

### What the check cannot see

The check proves the token can **read** each of the eight, not that it can
edit. A token given Read where the table asks for Edit passes here and fails at
the first deploy.

⚠️ **The check cannot tell whether the account has a workers.dev subdomain.**
A deploy asks for one when the app is published there, and an account that has
never registered one answers with an error that looks exactly like a missing
permission. The failure arrives at deploy time, naming the account and not the
token. Register a workers.dev subdomain in the Cloudflare dashboard, or deploy
to a custom domain only.

## What Lore stores

The token is **encrypted at rest**. What Lore shows of it is its prefix plus
eight characters (`cfut_a1B2c3D4`), or the first eight for an older token with
no prefix: enough to tell two tokens apart, and far too few to rebuild one.

⚠️ **Lore never shows the token back, not even right after you save it.** Here you
brought the token and already have it. The only way to change it is **Rotate
the secret**, in the account's menu (or `lore account rotate`), and nothing
is revealed after that either.

## The nightly check

Once a night Lore asks Cloudflare again about every Cloudflare account. If a
token has stopped passing, the account shows as **Invalid** with the reason,
and deploys through it are refused until the token is replaced. A token
revoked or narrowed at Cloudflare shows within a day on the Accounts page,
not at the first deploy that fails.

**Verify again**, in the account's menu, does the same thing on demand, which
is what you want right after widening a token at Cloudflare.

## Deleting an account does not revoke the token

⚠️ Deleting the account removes Lore's copy of the token, and the projects
it was lent to lose a place to deploy. The token itself goes on existing
and working, for anything else that holds it. To revoke it, go back to where
you created it, **API Tokens** for a user token or **Account API Tokens** for
an account-owned one, and delete it there.

## Next

- [Accounts](/lore/docs/project-accounts): lending the account to other projects,
  who can manage it, deleting it.
- [Deploying an app](/lore/docs/ship-deploying): pick the account and ship a
  build.
- [Notifications](/lore/docs/project-notifications): who is told about a
  failing token.
