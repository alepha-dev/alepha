# A throwaway server, from a shell

A server bought for an hour, enrolled with Lore, deployed to, tested and
deleted, with every step a command and no web page in the loop. This is the
loop an agent runs to try a change on a real machine.

You need:

- the [Lore CLI](/lore/docs/reference-cli), signed in;
- Scaleway's `scw` CLI, logged in, with an SSH key in your Scaleway project
  (Scaleway puts it on the servers it creates);
- `jq`;
- a scratch project to work in, in a folder of its own:

```bash
npm i -g @alepha/lore
lore login
mkdir scratch && cd scratch
lore project create scratch
lore project capability enable ship --option stacks
```

`project create` turns on **Deploy apps** and links the folder to the project,
so the commands below find it with no `-p`; `capability enable` adds
**Deploy stacks** and keeps the options already on. A scratch project of its
own is the safe choice for a throwaway server: deleting it at the end takes
everything in it.

## 1. Buy the server

```bash
brew install scw && scw login   # once, if you have no scw yet
lore machine provision --provider scaleway --output json > machine.json
M=$(jq -r .slug machine.json)
IP=$(jq -r .publicIp machine.json)
BASE=${IP//./-}.sslip.io   # 203-0-113-10.sslip.io
```

`provision` drives your own `scw`, so Lore holds no key to your cloud account.
It creates the machine in the project (named with three random words, or
`--name`), buys a server (`DEV1-S` in `fr-par-1` unless `--type` and `--zone`
say otherwise) whose cloud-init runs Bay's installer with a one-time token,
and returns once the machine is online, about three minutes later (`--timeout`,
300 seconds by default). `machine.json` holds its name, the server's id, zone
and public IP, and `"online": true`. If anything fails once the server exists,
`provision` terminates it before giving up.

The server is billed by the hour from here on. Its IP gives it a name with no
DNS to set up: `<anything>.<ip-with-dashes>.sslip.io` resolves to it.

**Another server**, bought by hand from any provider, enrols with the line
`lore machine create` prints, run over SSH:

```bash
IP=203.0.113.10
BASE=${IP//./-}.sslip.io
M=scratch-vps
lore machine create $M --output json | jq -r .install > install-line
ssh root@$IP "$(cat install-line)" && rm install-line
lore machine get $M
```

The token in that line works once, within 30 minutes. The machine reads
`online` once Bay has started. Terminate such a server with its provider at the
end, in place of the `scw` line of step 5.

## 2. Turn its apps on

Bay runs apps in containers, and the installer does not set Docker up. Then
the machine gets its apps, its base domain and public HTTPS, from Lore:

```bash
ssh root@$IP 'curl -fsSL https://get.docker.com | sh'
lore machine config set $M "{\"apps\":{\"enabled\":true,\"baseDomain\":\"$BASE\"}}"
lore machine ingress set $M --mode caddy --acme-email you@example.com
lore machine get $M
```

`config set` sends the machine its whole configuration, `ingress set` adds
Caddy on :80 and :443 with Let's Encrypt certificates, and `machine get` shows
it online with its modules and ingress. On the machine, `bay doctor` checks
Docker and Caddy.

## 3. Deploy a stack, on HTTPS

```yaml
# compose.yml
services:
  web:
    image: caddy:2.10
    x-lore:
      port: 80
```

```bash
lore stack create --file compose.yml --machine $M
lore stack deploy -e staging --test-hostname web
curl https://staging-scratch.$BASE/
```

The stack is named after the project, `scratch`. `--test-hostname web` serves
the `web` service on `<env>-<stack>.<ip-with-dashes>.sslip.io`, from the public
IP the machine connects to Lore from, and Caddy obtains a certificate for it:
the `curl` answers over a verified certificate, with Caddy's welcome page.

## 4. Deploy an app

An app scaffolded for Lore deploys with one command, which ends with where it
answers:

```bash
npm create alepha hello -- --infra lore --lore-project scratch
cd hello
npx alepha deploy
# → https://scratch-hello.203-0-113-10.sslip.io
cd ..
```

`--infra lore` writes `lore({ project })` into `alepha.config.ts` and mounts the
telemetry module, so the app reports its page views, Web Vitals and errors to
the project from the first deploy. The deploy creates the copy
`hello/production` on the one machine lent to the project, named
`<project>-<app>` there. `lore deploy -t latest -e production`, from `hello`,
redeploys the stored build.

## 5. Delete everything

```bash
lore apps destroy --app hello -e production --confirm hello/production
lore apps instance delete --app hello --env production --yes
lore stack destroy -e staging --yes
lore stack delete --yes
lore machine delete $M --yes
scw instance server terminate "$(jq -r .serverId machine.json)" zone="$(jq -r .zone machine.json)" with-ip=true with-block=true
lore project delete scratch --confirm scratch
```

Order matters, and Lore says so: a copy is forgotten only once its machine no
longer runs it, a stack only once no environment is left, a machine only once
no app, stack or job names it, and a project only once it is the home of no
machine. `machine delete` stops nothing on the server, which is why the server
goes with its provider, with its IP and its disk: a plain delete leaves both
billing. `scw instance server list`, `scw instance ip list` and
`scw block volume list` come back empty afterwards.
