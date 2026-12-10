# Cloudflare front door

A front door puts a Bay host behind a Cloudflare Tunnel. Bay runs two
`cloudflared` replicas that dial out to Cloudflare, and Cloudflare sends
your domains' traffic back through them. The host needs no inbound port:
a VPS can close 80 and 443, and a server at home works without opening a
port on the router.

Cloudflare terminates TLS, so Bay manages no certificate for a domain served
this way. Apps see the real client: Bay keeps the `Host` header, sets
`X-Forwarded-Proto: https`, and takes `X-Forwarded-For` from
`CF-Connecting-IP`, with Cloudflare's own client and country headers.

## What it needs

- A Linux host connected to Lore, with Docker.
- A Cloudflare host in Lore whose API token has _Cloudflare Tunnel: Edit_,
  _Notifications: Edit_, and _DNS: Edit_ on the zones of your domains. The
  token template Lore links to has all three.
- Outbound **7844**, UDP (QUIC) and TCP (its fallback), and outbound DNS to
  1.1.1.1 and 1.0.0.1.

## Turning it on

On the host's **Front door** tab in Lore, pick the Cloudflare host and turn
it on, or from a shell:

```
lore host front-door on <host> --cloudflare <cloudflare-host>
```

Lore creates a tunnel named after the host and hands Bay its token. Bay
starts the two replicas and opens the front-door listener. Nothing changes
for your domains yet: their DNS still points where it did, and the host
still answers on 80 and 443.

After each deploy, Lore writes the tunnel's routes: one per domain it
deploys to the host. A domain only Bay knows gets no route, and is listed as
unknown on the Front door tab.

## Adopting a domain

Adopting moves a live domain to the tunnel:

```
lore host front-door adopt <host> shop.example.app
```

1. Lore checks the app answers **through the tunnel** first, on a throwaway
   name with the domain as its `Host` header. If it does not, DNS is not
   touched.
2. Lore records what the name has now (its A and AAAA records, or a Worker
   custom domain), removes it, and writes its own proxied CNAME to the
   tunnel, commented `managed by Lore, host <slug>`.
3. Lore requests the domain through Cloudflare. If it does not answer, Lore
   puts the recorded records back on its own.

Once adopted, Bay stops renewing the domain's certificate.

`lore host front-door release <host> <domain>` puts the recorded records
back and removes Lore's CNAME.

## Closing the public ports

Once every domain is adopted and none is unknown, the Front door tab offers
**Close public ports** (`lore host front-door close <host>`). Bay then opens
neither 80 nor 443 and manages no certificate. Close them in the firewall
too.

A host with closed ports gives up:

- the test hostname Lore makes for an app with no domain (`*.sslip.io`);
- stack services with `x-lore.tcp` or `x-lore.tls`: a tunnel carries HTTP
  only, and both Bay and Lore refuse these on a closed host;
- any domain not adopted: it no longer reaches the host.

`lore host front-door reopen <host>` opens them again.

## Limits Cloudflare sets

- A request body is at most **100 MB** on the Free and Pro plans: larger
  uploads fail at Cloudflare, before they reach the app.
- Cloudflare waits **100 seconds** for a response to start, and closes a
  websocket idle for 100 seconds. Send a heartbeat on long-lived sockets.
- Turn on **Smart Tiered Cache** in the zone, and add the free rate-limiting
  rule on your sign-in path.

## Watching it

`bay doctor` checks a front-door host: each replica answers ready, the
confinement table is in place, each replica reaches the front-door listener
(dialled from inside the replica's own network, so run it with `sudo`),
Cloudflare is reachable on 7844, and nothing answers on 80 or 443 on a
public address.

Lore's uptime monitors probe a domain through Cloudflare, like any visitor:
add an `http` monitor on each adopted domain. Lore also asks Cloudflare for
its Tunnel Health Alert, once per account, by email to the instance's
administrators: it fires when a tunnel
loses every connection, with no stated delay.

## A host firewall

The replicas reach Bay's listener on `10.254.254.1:7880`, through the
`bay-cfd0` bridge. A host firewall that drops incoming traffic by default
drops this too, and every request through the tunnel then hangs.

- **ufw**: Bay adds the rule itself when the front door is turned on, and
  removes it when it is turned off, whether ufw is active or not. It reads,
  in `sudo ufw show added`:

  ```
  ufw allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp comment 'bay front door'
  ```

- **Another firewall** (firewalld, your own nftables ruleset): accept TCP
  from `bay-cfd0` to `10.254.254.1` port `7880` on input. Bay's table still
  drops everything else from the bridge first, so this rule opens nothing
  more.

`sudo bay doctor` says when a replica cannot reach the listener
(`replica to listener`), which is how this shows up.

## A server at home

Nothing changes on the router: no port forward, no dynamic DNS. Put the
server on its own network (a guest VLAN, or its own router port with client
isolation) so a compromised app cannot reach the rest of the house.

The replicas are confined anyway. Bay's nftables table (`inet
bay_frontdoor`) lets a replica reach only the front-door listener, the
pinned resolvers on 53 and public addresses on 7844. No other port of the
host, no private, link-local or CGNAT address, and no other container. A
replica runs read-only, with no capability, under a memory ceiling, and
does not start while the table is missing.

## Break-glass

The front door can break the app that manages it: if Lore itself is served
through a tunnel, a bad route or a lost tunnel can take Lore down, and with
it the buttons that fix it.

- **Cloudflare keeps the last routes it was given.** A Lore that restarts
  or is down changes nothing for the traffic.
- **Fix DNS by hand**: in the Cloudflare dashboard, under the zone's DNS,
  delete the CNAME commented `managed by Lore, host <slug>` and put back the
  record it replaced. The Front door tab and `lore host front-door status`
  show what that record was while Lore is up; note it before a risky change.
  A Worker custom domain goes back under _Workers & Pages_, the Worker,
  _Domains & Routes_.
- **Fix the routes by hand**: _Zero Trust_, _Networks_, _Tunnels_, the
  host's tunnel, _Public hostnames_. Every route goes to
  `http://10.254.254.1:7880`.
- **Restart the replicas** on the host: `sudo bay runtimes update` rolls
  them one at a time; restarting Bay adopts the running ones.
- **The token** is in `<root>/frontdoor/cloudflared/token` (by default
  `/opt/bay/data/frontdoor/cloudflared/token`), readable by the replicas'
  user only. Never copy it elsewhere: rotate it from Lore
  (`lore host front-door rotate <host>`) instead.
- **Reopen the ports by hand** if Lore cannot: open 80 and 443 in the
  firewall and point the DNS back at the host. Bay reopens them once Lore
  says so; until then, reopening the firewall alone serves nothing.
