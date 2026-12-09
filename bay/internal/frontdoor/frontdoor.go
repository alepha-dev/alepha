/*
Package frontdoor is where a Cloudflare Tunnel meets Bay (epic #E200 of the
Alepha project, folio #F1586).

`cloudflared` runs in Docker on a network of its own, and forwards plain HTTP
to one listener bound to that network's gateway address. The names and
addresses here are fixed, so that the nftables table confining the replicas,
the listener and the tunnel's ingress (written by Lore) all name the same
things:

	network   bay-frontdoor   (Docker bridge, IPv6 off)
	bridge    bay-cfd0        (the Linux interface, matched by nftables)
	subnet    10.254.254.0/29
	gateway   10.254.254.1    (Bay's front-door listener, port 7880)

10.254.254.0/29 rather than a 172.x or 192.168.x block: Docker's default
address pools hand those out to every Compose project, and a front-door network
that overlapped one would fail to create. A host whose own network already uses
it reports the failure on its inventory.
*/
package frontdoor

import (
	"net"
	"strconv"
)

const (
	// Network is the Docker network the replicas run on.
	Network = "bay-frontdoor"
	// Bridge is the Linux bridge Docker creates for Network, named so that
	// the nftables rules can match it by `iifname`.
	Bridge = "bay-cfd0"
	// Subnet is the network's fixed address range.
	Subnet = "10.254.254.0/29"
	// Gateway is the bridge's own address on the host: the only address of
	// the host a replica may reach.
	Gateway = "10.254.254.1"
	// ListenPort is the front-door listener's port on Gateway.
	ListenPort = 7880
)

// ListenAddr is where Bay's front-door listener binds: the gateway only,
// never 0.0.0.0 and never a public interface.
func ListenAddr() string {
	return net.JoinHostPort(Gateway, strconv.Itoa(ListenPort))
}

// Origin is the service a tunnel's ingress rule names for every hostname:
// the listener, by IP. Never `localhost`, which may resolve to `::1`, and
// never the host network.
func Origin() string {
	return "http://" + ListenAddr()
}
