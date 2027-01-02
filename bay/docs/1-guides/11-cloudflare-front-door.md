# Cloudflare front door

The `cloudflare` ingress puts a Bay machine behind a Cloudflare Tunnel. Bay
runs `cloudflared` replicas that dial out to Cloudflare, and Cloudflare sends
your domains' traffic back through them. Nothing listens on 80 or 443: a VPS
can keep them closed, and a server at home works without opening a port on
the router.

Cloudflare terminates TLS, so no certificate is managed on the machine. Apps
see the real client: Bay keeps the `Host` header, sets
`X-Forwarded-Proto: https`, takes `X-Forwarded-For` from `CF-Connecting-IP`,
and keeps Cloudflare's own client and location headers, from the replicas
only.

The other ingress modes, `caddy` and `none`, are in
[Ingress](/bay/docs/guides-installation#ingress).

## What it needs

- A Linux machine running Bay as root, with apps on (`apps:enabled`), Docker,
  and `nft` (`apt install nftables`): without it no replica runs.
- A link to Lore, which creates the tunnel through a Cloudflare account and
  hands Bay its token. See [Lore connector](/bay/docs/guides-lore-connector).
- Outbound **7844**, UDP (QUIC) and TCP, and outbound DNS to `1.1.1.1` and
  `1.0.0.1`.

## Turning it on

In Lore, on the machine's **Settings** tab, under **Ingress**, pick
**Cloudflare tunnel** and a Cloudflare account serving `ingress`, or from a
shell:

```bash
lore machine ingress set <machine> --mode cloudflare --account <id>
```

Lore creates a tunnel for the machine, routes to it the domains of the
machine's apps, and sends the machine a configuration with
`apps:ingress:mode` set to `cloudflare` and the tunnel's token in
`apps:ingress:cloudflare:tunnelToken`. Pointing each domain's DNS at the
tunnel, and saving the ingress again after adding a domain, are described in
Lore's [Ingress](/lore/docs/project-hosts#ingress).

A tunnel made at Cloudflare by hand works too: paste its token in Lore, or set
it on the machine, then route its hostnames to `http://10.254.254.1:7880` at
Cloudflare.

```bash
echo '<tunnel token>' | sudo bay set apps:ingress:cloudflare:tunnelToken -
sudo bay set apps:ingress:mode cloudflare
```

The installer does not take `BAY_INGRESS=cloudflare`: link the machine first,
then set its ingress in Lore.

## What Bay runs

On every start, every configuration change and every new domain, Bay puts the
front door in place, in this order:

1. the Docker network `bay-frontdoor` (bridge `bay-cfd0`, `10.254.254.0/29`);
2. the nftables table `inet bay_frontdoor`, which confines the replicas
   (below);
3. where `ufw` is installed, one rule letting the bridge reach the front-door
   listener;
4. a second listener of Bay's proxy on `10.254.254.1:7880`, the network's
   gateway: the address the tunnel forwards to;
5. the token, in `<data dir>/ingress/cloudflared/token` (`/var/lib/bay` unless
   `apps:dataDir` says otherwise), readable by the replicas' user only;
6. the replicas, `apps:ingress:cloudflare:replicas` of them (2 by default, 4 at
   most), started one at a time so one keeps the tunnel while the next
   connects.

Each replica runs `cloudflared`, pinned by digest, as a non-root user, with no
capability, a read-only root, a 256 MB memory ceiling and a fixed address. It
reads its token from a read-only mount, never from its environment or command
line. Docker never restarts it on its own, since after a reboot it would start
before the nftables table: Bay starts it, and every 30 seconds starts again a
replica that stopped.

A new token (rotated in Lore) changes the replicas, which Bay recreates one at
a time. Restarting Bay keeps the replicas that still match.

Switching to another mode removes all of it: the replicas, the listener, the
nftables table, the `ufw` rule, the token and the network.

## Confining the replicas

A tunnel's routes are written by whoever holds the Cloudflare account, not by
Bay. Were the replicas free to reach anything, a stolen API token could route
a hostname to the machine's SSH, an app's loopback port or the local network.
So the table `inet bay_frontdoor` lets traffic from the bridge reach three
things only:

- the front-door listener, `10.254.254.1:7880`;
- Cloudflare's edge on port 7844, at public addresses;
- the two pinned resolvers, `1.1.1.1` and `1.0.0.1`, on port 53.

No other port of the machine, no private, loopback, link-local or CGNAT
address, and no other container. Docker's own chains are not edited: a drop in
Bay's table is final whatever they accept.

If the table disappears (an `nft flush ruleset`, a firewall reload), Bay puts
it back within 30 seconds; when it cannot, it stops the replicas rather than
run them unconfined.

## A host firewall

The replicas reach the listener through the `bay-cfd0` bridge. A firewall that
drops incoming traffic by default drops this too, and every request through
the tunnel then hangs.

- **ufw**: Bay adds the rule itself when the front door is applied, and
  removes it when the mode changes. In `sudo ufw show added` it reads:

  ```
  ufw allow in on bay-cfd0 to 10.254.254.1 port 7880 proto tcp comment 'bay ingress'
  ```

- **Another firewall** (firewalld, your own nftables ruleset): accept TCP
  from `bay-cfd0` to `10.254.254.1` port `7880` on input. Bay's table still
  drops everything else from the bridge first, so this rule opens nothing
  more.

Closing 80 and 443 is the firewall's job: Bay opens neither in this mode.

## What a tunnel cannot carry

A tunnel carries HTTP only. A stack service with `x-lore.tcp` or `x-lore.tls`
is refused on a machine with the `cloudflare` ingress.

## Watching it

`sudo bay doctor` checks the front door (`apps.ingress`): the token is set,
`nft` is installed and the table is in place, the listener answers as Bay's,
and how many replicas hold a connection to Cloudflare. It fails when none
does, and warns when some do not. Without `ufw`, it also prints the rule
another firewall needs.

The machine reports the same to Lore in its inventory, replica by replica.

## A server at home

Nothing changes on the router: no port forward, no dynamic DNS. Put the server
on its own network (a guest VLAN, or its own router port with client
isolation) so a compromised app cannot reach the rest of the house. The
replicas are confined anyway, as above.

## Break-glass

The front door can break the app that manages it: if Lore itself is served
through a tunnel, a bad route or a lost tunnel can take Lore down, and with it
the buttons that fix it.

- **Cloudflare keeps the last routes it was given.** A Lore that restarts or
  is down changes nothing for the traffic.
- **Fix the routes by hand** in the Cloudflare dashboard, under the tunnel's
  public hostnames. Every route goes to `http://10.254.254.1:7880`.
- **Fix DNS by hand** in the zone's DNS: each domain is a proxied CNAME to
  `<tunnel id>.cfargotunnel.com`.
- **Restart the replicas**: `sudo bay restart` brings the front door back,
  table first.
- **The token** stays in its file on the machine. Never copy it elsewhere:
  rotate it from Lore instead.
- **Serve without the tunnel**: `sudo bay set apps:ingress:mode caddy` (with
  `apps:ingress:caddy:acmeEmail`) removes the front door and serves on 80 and
  443; open them in the firewall and point the DNS at the machine. On a linked
  machine, change the ingress in Lore too once it is back, so that its next
  configuration does not undo it.
