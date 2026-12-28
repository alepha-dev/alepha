# Self-hosting

Lore ships as one Docker image that runs on its own. There is no database to
install, no migration step and no seed command.

## Run it

```bash
docker run -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore
```

That is the whole thing, with no environment variable to set. Open
`http://localhost:3000` and register.

Everything Lore stores lives in the `/data` volume. The image is built for
`linux/amd64` and `linux/arm64`, so it runs as it is on an ARM server, a
Raspberry Pi or an Apple Silicon Mac: Docker pulls the one that matches the
machine.

### Bind mounts and file ownership

The container runs as **uid 1000**, not root.

A **named volume** (`-v lore:/data`) inherits its ownership from the image,
which is set up for that user, and needs nothing.

A **bind mount** (`-v /srv/lore:/data`) does not: the host directory keeps its
own ownership, and the first write fails. Fix it on the host before starting
the container:

```bash
sudo mkdir -p /srv/lore
sudo chown 1000:1000 /srv/lore
```

If you do not need a bind mount, a named volume is the simpler answer.

## What happens on first boot

None of this is a malfunction:

- **The database is created and migrated** at `/data/lore.db`. By default, a
  self-hosted Lore runs on Bun with SQLite, so there is no separate database to
  run. To run against Postgres instead, pass a `postgres://` URL in
  `DATABASE_URL` — migrations run on boot either way.
- **A unique `APP_SECRET` is generated** into `/data/.app_secret`, mode `0600`.
  It signs sessions and tokens, and every install gets its own: a secret baked
  into a public image would be shared by all of them. It is generated again
  only if you delete it, which would sign every existing session out.
- **Registration is open, and the first account to register becomes the
  administrator.** Everyone who registers afterwards is a user (see
  [Accounts and roles](#accounts-and-roles)).
- **Files, emails and analytics all live under `/data`**, because nothing
  external is configured yet.

The container says so in its own log while no account exists:

```txt
WARN No accounts exist. Registration is open and the first account will become the administrator.
```

> ⚠️ **Create the first account before the instance is reachable from the
> internet.**
>
> Whoever registers first becomes the administrator. On a laptop or inside a
> private network that does not matter. On a host that already resolves
> publicly, a stranger can take the instance while you are still reading this
> page. Start it, register, and only then put it behind a public address.

Once your account exists:

1. Open **Admin ▸ Parameters** and set `registrationAllowed` to `false`.
2. Invite people by email from a project's **Settings ▸ Members**. An
   invitation carries a token that works on a closed instance, so closing
   registration does not shut out the people you invite. See
   [Members](/lore/docs/project-members).

## Configuration

Nothing is required. Each group of variables below turns on one thing, which
stays off until the group is set.

### ⚠️ Some variables freeze at first boot

Lore keeps its registration and sign-in settings in its database, so an
administrator can change them from **Admin ▸ Parameters** without a restart.
The environment variables that map onto those settings are **first-boot
defaults**: the first time an administrator opens **Admin ▸ Parameters**,
every one of these settings is saved, and from that moment the saved value
wins over the environment.

That covers `REGISTRATION_ALLOWED`, `TURNSTILE_SITE_KEY` and the four settings
derived from the email configuration (`verifyEmailRequired`,
`resetPasswordAllowed`, `signIn` and `deviceTrust`).

**Adding one of them to a running instance does nothing.** Adding a mail server
a week after setup means setting `EMAIL_HOST` (or the Cloudflare pair below)
_and_ turning email verification, password reset, the email code (`"code"` in
`signIn`) and `deviceTrust` on in **Admin ▸ Parameters**. Otherwise it looks as
if the container ignores its environment.

Everything else on this page (`DATABASE_URL`, `S3_*`, `ADMIN_EMAIL`, the
sign-in provider credentials, `SERVER_PORT`) is read on every boot and is not
affected.

### Email

| Variable       | Default | Description                                    |
| -------------- | ------- | ---------------------------------------------- |
| `EMAIL_HOST`   | -       | SMTP host. Setting it enables all of the below |
| `EMAIL_PORT`   | `587`   | SMTP port                                      |
| `EMAIL_USER`   | -       | SMTP username                                  |
| `EMAIL_PASS`   | -       | SMTP password                                  |
| `EMAIL_FROM`   | -       | Default sender address                         |
| `EMAIL_SECURE` | `false` | Use TLS on connect                             |

Without a mail server, Lore can send through Cloudflare Email Sending over its
REST API instead: set `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` (a token
with the Email Sending scope) and `EMAIL_FROM`, an address on a domain set up
for Email Sending. That pair enables the same features as `EMAIL_HOST`.

With neither `EMAIL_HOST` nor the Cloudflare pair there is no email
verification, no password reset and no sign-in by email code. All three finish
by sending a code, so all three stay off: otherwise a new account would wait
on a "check your inbox" screen forever.

`EMAIL_ENABLED` overrides that judgement in either direction. It is for a setup
whose mail transport the container cannot see for itself: mail relayed by a
sidecar, or read straight out of `/data/emails` by an operator who is happy to
do that. Setting it does **not** configure a transport. It only says one exists.

Mail that would have been sent is still written to disk, one JSON file per
recipient under `/data/emails`. That is the way out when someone needs a link
and there is no mail server:

```bash
docker exec <container> ls /data/emails
```

### Signing in

The sign-in page asks for an email address first, then shows what that
account uses. With mail:

- **An account with a password** gets the password, with **Forgot password?**
  under it.
- **Any other address** gets a code by mail. Its first code creates the
  account, so signing in and signing up are one screen. An address with no
  account, on an instance whose registration is closed, gets a mail saying so
  instead of a code, unless it was invited.
- **A new browser** asks for a code even after the right password, once every
  90 days per browser. This is the `deviceTrust` setting; turning it off in
  **Admin ▸ Parameters** makes a password enough everywhere.

A passkey works on every account that has added one, and the sign-in providers
below show under the address. When `TURNSTILE_SITE_KEY` is set, the captcha
guards every step that sends a code, and shows only when Cloudflare wants a
person to click it.

**Without mail**, the page is one screen: the address, the password, the
passkey and the providers. An instance without mail gives up three things,
because all three finish by sending a code:

- signing in or signing up by code;
- **Forgot password?**, which is not shown. An administrator sets a new
  password from **Admin ▸ Users**, on the account's page;
- the code that confirms a new browser.

These are the `signIn` and `deviceTrust` settings (`["code", "password",
"passkey"]` and on with mail, `["password", "passkey"]` and off without), which
**Admin ▸ Parameters** edits like the settings above. Add `"code"` or turn
`deviceTrust` on only once mail can leave the instance: the page would
otherwise promise a code that never arrives.

### Sign-in providers

| Variable                                                                   | Description         |
| -------------------------------------------------------------------------- | ------------------- |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`                                | Sign in with Google |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`                                | Sign in with GitHub |
| `APPLE_CLIENT_ID` / `APPLE_TEAM_ID` / `APPLE_KEY_ID` / `APPLE_PRIVATE_KEY` | Sign in with Apple  |

Every variable of a row is needed. With one missing, the provider is not
offered and its button does not appear, so a half-configured provider is
invisible, not broken.

Each provider asks for the address it sends people back to:
`https://<your domain>/oauth/callback`, the same for all three.

Somebody who already has an account adds a provider to it from **Account ▸
Security ▸ Sign-in methods**.

#### Sign in with Apple

It needs a paid Apple Developer account and an instance on an https domain. In
**Certificates, Identifiers & Profiles**:

1. Under **Identifiers**, open or create an **App ID** and turn on **Sign in
   with Apple**.
2. Create a **Services ID**: its identifier is `APPLE_CLIENT_ID`. Turn on
   **Sign in with Apple**, press **Configure**, choose the App ID, and give
   your domain and the return address above.
3. Under **Keys**, create a key with **Sign in with Apple** for that App ID and
   download its `.p8` file, which Apple gives once. The file's contents are
   `APPLE_PRIVATE_KEY`, with each line break written as `\n`, and the key's ID
   is `APPLE_KEY_ID`.
4. `APPLE_TEAM_ID` is the 10-character ID beside your name.

Lore signs what Apple asks for from that key, so nothing expires.

To let your own build of the mobile app use the iPhone's sheet too, set
`APPLE_NATIVE_CLIENT_IDS` to the app's identifier: see
[Sign-in sheets on your own build](/lore/docs/start-mobile-app#sign-in-sheets-on-your-own-build).

People may hide their email from you: their account then has an
`@privaterelay.appleid.com` address. Apple delivers to it only from a sender it
knows: under **Services ▸ Sign in with Apple for Email Communication**, add the
domain your instance sends mail from. That domain needs SPF or DKIM.

### Object storage

| Variable               | Description                                                        |
| ---------------------- | ------------------------------------------------------------------ |
| `S3_ENDPOINT`          | S3-compatible endpoint. Setting it switches storage off the volume |
| `S3_BUCKET_NAME`       | Bucket holding every uploaded file                                 |
| `S3_ACCESS_KEY_ID`     | Access key                                                         |
| `S3_SECRET_ACCESS_KEY` | Secret key                                                         |

Without these, avatars, project icons and the files attached to folios and
quests all live under `/data`, which is where the backup already is.

### Daily repository backups

| Variable                           | Description                                                      |
| ---------------------------------- | ---------------------------------------------------------------- |
| `CODE_BACKUP_S3_ENDPOINT`          | S3-compatible endpoint. Setting it moves the daily bundles there |
| `CODE_BACKUP_S3_BUCKET_NAME`       | Bucket holding the daily bundles                                 |
| `CODE_BACKUP_S3_REGION`            | Region, when the provider needs one                              |
| `CODE_BACKUP_S3_ACCESS_KEY_ID`     | Access key                                                       |
| `CODE_BACKUP_S3_SECRET_ACCESS_KEY` | Secret key                                                       |

Lore keeps [one bundle per hosted repository per day](/lore/docs/build-repositories#backups-and-automatic-hydration)
for 30 days. Without these variables they sit beside your other files, and
whoever holds the `S3_*` key, or the volume, can delete them.

To make them safe from that, use another bucket, at another provider if you can:

- a key that lists, reads and writes files, and **cannot delete** them or change
  the bucket's settings;
- a retention lock of 30 days on every file;
- a lifecycle rule that deletes files after 31 days, since Lore's key cannot.

Lore writes a fresh bundle every 20 days for a repository nobody pushes to, so
the lifecycle rule never removes the last one.

### Captcha

| Variable               | Description                                  |
| ---------------------- | -------------------------------------------- |
| `TURNSTILE_SITE_KEY`   | Public site key, shown in the widget         |
| `TURNSTILE_SECRET_KEY` | Secret key, used to verify a submitted token |

⚠️ Set **both**. The site key alone turns the requirement on and shows the
widget. Without the secret key every submission is refused.

### Push notifications

| Variable                   | Description                                                          |
| -------------------------- | -------------------------------------------------------------------- |
| `FCM_SERVICE_ACCOUNT_JSON` | The Firebase service account key, as one line of JSON. It is secret. |

Pushes to iOS and Android travel through Firebase Cloud Messaging, from the
Firebase project the mobile app was built with. Without the variable the
**Push** channel can be chosen and reaches no phone.

### Live updates of the mobile app

| Variable              | Description                                                                       |
| --------------------- | --------------------------------------------------------------------------------- |
| `OTA_DOWNLOAD_SECRET` | Signs the downloads. A long random value of your own. Setting it turns updates on |

Only an instance with its own build of the mobile app needs this. It adds
**Live updates** to the admin, where you choose which update each phone gets,
as described in
[The mobile app](/lore/docs/start-mobile-app#live-updates-on-your-own-build).

### Overrides

| Variable               | Default                   | Description                                                                                                                                                                                                           |
| ---------------------- | ------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `APP_SECRET`           | generated into `/data`    | Signing secret. Set it to manage the key yourself                                                                                                                                                                     |
| `DATABASE_URL`         | `sqlite:///data/lore.db`  | Database connection (`sqlite:///path` or `postgres://...`)                                                                                                                                                            |
| `SERVER_PORT`          | `3000`                    | Port inside the container                                                                                                                                                                                             |
| `ADMIN_EMAIL`          | -                         | An address granted admin, once verified if email is on                                                                                                                                                                |
| `PUBLIC_URL`           | -                         | This Lore's public address, e.g. `https://lore.example.com`. Links in emails, GitHub webhooks, the `lore login` hints and the `SIGIL_SINK` of every app it deploys are built from it: set it before you deploy an app |
| `REGISTRATION_ALLOWED` | `true`                    | Whether strangers may register                                                                                                                                                                                        |
| `EMAIL_ENABLED`        | derived from `EMAIL_HOST` | Whether mail can leave this instance                                                                                                                                                                                  |

> ⚠️ **`REGISTRATION_ALLOWED=false` is honoured from first boot, except while
> no account exists.**
>
> A fresh instance with registration closed has no administrator, and creating
> one is the very thing that is closed, so it could never be opened again from
> the browser. Lore therefore keeps registration reachable until the first
> account exists, and logs a warning each time that rule applies. Closing an
> instance is one click in **Admin ▸ Parameters** once you have an account, and
> that is the route to prefer.

## Behind a reverse proxy

The container serves plain HTTP. Put HTTPS in front of it for anything
reachable from the internet: secure cookies and OAuth redirects both need it.

The proxy has to forward the original host and protocol. Otherwise Lore builds
its links from what the proxy sees, and OAuth callbacks land nowhere:

```nginx
location / {
    proxy_pass http://127.0.0.1:3000;
    proxy_set_header Host              $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For   $proxy_add_x_forwarded_for;
}
```

## Backup

`/data` is the entire state: the database, the signing secret, uploaded files
and any mail on disk. Backing up means copying the volume.

```bash
docker run --rm -v lore:/data -v "$PWD:/backup" alpine \
  tar czf /backup/lore-backup.tar.gz -C /data .
```

Restoring is the same command in reverse, into an empty volume, with the
container stopped.

⚠️ **`/data/.app_secret` seals every secret Lore stores**: the environment
variables of every app instance, registry credentials, and the `APP_SECRET` of
every app running on a Bay machine, which Lore keeps so that a rebuilt machine
gets its keys back. Losing that file loses every sealed value at once. A Lore
image running on Bay is not backed up by Bay either, since the image has no
database Bay can snapshot. Back the volume up yourself, and keep a copy of
`/data/.app_secret` somewhere apart from the machine.

## Upgrading

Take a backup, pull the new tag and restart. Migrations run on boot.

```bash
docker pull ghcr.io/alepha-dev/lore:latest
docker stop lore && docker rm lore
docker run -d --name lore -p 3000:3000 -v lore:/data ghcr.io/alepha-dev/lore:latest
```

Images are tagged `:<version>` and `:latest`, nothing else. Pin a version if
you prefer to choose when to move.

⚠️ **Downgrading is not supported once a migration has run.** An older image
does not know how to undo a newer schema, and there is no down-migration. The
backup you took before the upgrade is the way back.

### Which image goes with a given version

Every release is published as `ghcr.io/alepha-dev/lore:<version>`, the same
version as the `@alepha/lore` package and the release's git tag. Pin that tag
when you want one specific version instead of whatever `:latest` points at.

## Accounts and roles

Every account has one role on the instance:

| Role      | What it may do                                                                                                 |
| --------- | -------------------------------------------------------------------------------------------------------------- |
| **admin** | Everything, including **Admin** and every project.                                                             |
| **user**  | Create projects, and use the assistant in the projects they are a member of. Everyone who registers is a user. |

What someone may do inside a project is set by their rank in it (see
[Members](/lore/docs/project-members)); the role only decides what they may do
on the instance.

- **Disable an account.** Open **Admin ▸ Users**, open the account: **Disable user** stops it from signing in,
  and keeps everything it wrote.
  Enable it again from the same place.

`ADMIN_EMAIL` grants the admin role to that address once it is verified.

## Moderation

Members report what should not be there: a chat message, a direct message, a
bot's answer or a comment (see
[Reporting a message](/lore/docs/project-chat#reporting-a-message)). Every
admin is told, in the header bell and by email. Neither quotes the content.

Open **Admin ▸ Reports** to answer them. A report shows a copy of what was
written, its files, where it was, who wrote it, who reported it and why:

- **Remove content** deletes the message or the comment from its conversation,
  with its files, and closes every report of it. The inbox messages it caused
  stay, without its text. Emails and phone notifications already sent cannot be
  taken back.
- **Dismiss** closes the report and leaves the content where it is.

The copy is all an admin sees. A report from a private room or a direct message
gives no access to the conversation.

To refuse words outright, list them in **Admin ▸ Parameters**, under
**Lore ▸ Moderation**. A message or a comment that holds one is not sent, and
its author is told which word. Only whole words match, whatever their case and
accents: `spam` refuses "SPAM!" and lets "antispam" through. An entry with
symbols, such as `c++`, matches as it is written. The list starts empty.

## Legal pages

Lore ships no legal text: whoever runs an instance publishes its own. An admin
writes them in **Admin ▸ Parameters**, under **Lore ▸ Legal pages**, in
Markdown:

| Field              | Published at |
| ------------------ | ------------ |
| **Legal notice**   | `/legal`     |
| **Privacy policy** | `/privacy`   |
| **Terms of use**   | `/terms`     |

A page left empty does not exist: its address answers the not-found page, and
nothing links to it. Once one is written, the footer of the home page and the
sign-in and sign-up pages link to it, and the sign-up form says that creating an
account accepts the terms of use and the privacy policy, naming only those that
exist.

## Health

The image declares a `HEALTHCHECK` on `/health`, which answers 503 until Lore
has migrated its database and is ready. `docker ps` shows the container
`healthy` a few seconds after it starts, and Compose can wait for it:

```yaml
services:
  lore:
    image: ghcr.io/alepha-dev/lore
    volumes: [lore:/data]
  proxy:
    image: nginx
    depends_on:
      lore:
        condition: service_healthy
volumes:
  lore:
```

## What the image contains

Each release of the image carries its evidence, for a security review or an
SBOM requirement:

- **An SBOM attestation** (SPDX) listing the base image's packages and the npm
  packages bundled into Lore, plus the build's own CycloneDX list inside the
  image at `/app/sbom.cdx.json`.
- **A provenance attestation** (SLSA), recording how and from which commit the
  image was built.

Read them from the registry, without pulling the image:

```bash
docker buildx imagetools inspect ghcr.io/alepha-dev/lore:latest --format '{{json .SBOM}}'
docker buildx imagetools inspect ghcr.io/alepha-dev/lore:latest --format '{{json .Provenance}}'
```

## Next

- [Quickstart](/lore/docs/start-quickstart): your account, a project and a
  first quest.
- [Members](/lore/docs/project-members): invite your team.
- [The lore CLI](/lore/docs/reference-cli): point it at your instance with
  `LORE_URL`.
- [Assistant](/lore/docs/agents-assistant): connecting an Agent host so chat
  agents and the assistant panel answer on your instance.
