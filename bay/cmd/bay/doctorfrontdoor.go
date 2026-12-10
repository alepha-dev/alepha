package main

import (
	"context"
	"errors"
	"fmt"
	"net"
	"os"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
	"github.com/alepha-dev/bay/internal/runner"
)

// edgeHost is a Cloudflare Tunnel edge name a replica connects to on 7844.
const edgeHost = "region1.v2.argotunnel.com"

// Seams for the front-door checks, so a test stands in for a network, a
// kernel table and interfaces it cannot have.
var (
	edgeDial = func(network, addr string) (net.Conn, error) {
		return net.DialTimeout(network, addr, 3*time.Second)
	}
	frontDoorInstalled = func(ctx context.Context) (bool, error) { return frontdoor.Installed(ctx) }
	publicAddrs        = publicInterfaceAddrs
	frontDoorGOOS      = runtime.GOOS
	// replicaPID is the process of replica i, false when it is not running;
	// an error when Docker cannot be asked.
	replicaPID = func(i int) (int, bool, error) {
		d, err := runner.NewDocker("")
		if err != nil {
			return 0, false, err
		}
		u, ok := d.Usage(frontdoor.ReplicaKey(i))
		return u.PID, ok && u.PID > 0, nil
	}
	doctorEUID      = os.Geteuid
	dialFromReplica = func(pid int, addr string) error {
		return frontdoor.DialFrom(pid, addr, 3*time.Second)
	}
)

/*
frontDoorChecks is `bay doctor` on a front-door host (#E200): skipped when
the cached welcome's front door is not `cloudflare`.

  - each cloudflared replica answers ready on its metrics port;
  - the confinement table is in place, without which no replica runs;
  - each running replica reaches the listener, dialled from its own network
    namespace: the table accepting it is not enough, a host firewall's drop
    in another base chain wins (#Q4908);
  - the edge is reachable on 7844 over TCP (the HTTP/2 fallback). QUIC is
    UDP, which a dial cannot prove: a replica holding connections does;
  - 80 and 443 answering on a public interface is a warning, whatever the
    host's public ports are: open, they still expose it; closed, something
    other than Bay answers there.
*/
func frontDoorChecks(root string) []check {
	fd := cachedFrontDoor(root)
	if !fd.Cloudflare() {
		return nil
	}
	if frontDoorGOOS != "linux" {
		return []check{{Name: "front door", Detail: "Lore turned this host's front door on, and a front door runs on Linux only"}}
	}
	ctx := context.Background()
	var checks []check
	ready := 0
	// Replicas are numbered from 1, as ReadyProbe and ReplicaAddress take
	// them: from 0, the first probe hit the network's gateway (#Q4905).
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		r := frontdoor.ReadyProbe(ctx, i)
		c := check{Name: "cloudflared " + strconv.Itoa(i)}
		switch {
		case r.Ready:
			ready++
			c.OK, c.Detail = true, fmt.Sprintf("ready, %d connection(s) to Cloudflare", r.Connections)
		case r.Err != nil:
			c.Detail = "not ready: " + r.Err.Error() + ". bay status shows the replicas; sudo bay runtimes update rolls them again"
		default:
			c.Detail = "running, but holds no connection to Cloudflare: check the egress below"
		}
		checks = append(checks, c)
	}

	installed, err := frontDoorInstalled(ctx)
	conf := check{Name: "cloudflared confinement"}
	switch {
	case err != nil:
		conf.Detail = err.Error() + ": the replicas do not start without it"
	case !installed:
		conf.Detail = "the nftables table inet " + frontdoor.TableName + " is missing: restart Bay, which applies it before any replica starts"
	default:
		conf.OK, conf.Detail = true, "the nftables table inet "+frontdoor.TableName+" is in place: it lets a replica reach the front-door listener, the pinned resolvers and Cloudflare on 7844, and nothing else"
	}
	checks = append(checks, conf, listenerPathCheck())

	edge := check{Name: "egress 7844"}
	if conn, err := edgeDial("tcp", net.JoinHostPort(edgeHost, strconv.Itoa(frontdoor.EdgePort))); err != nil {
		edge.Detail = "TCP to " + edgeHost + ":7844 fails (" + err.Error() + "): open outbound 7844, TCP and UDP, in the firewall"
	} else {
		conn.Close()
		edge.OK, edge.Detail = true, "TCP reaches Cloudflare"
		if ready > 0 {
			edge.Detail += "; a replica is connected, so UDP (QUIC) or its TCP fallback works"
		} else {
			edge.Detail += "; UDP (QUIC) is not provable by a dial: allow outbound UDP 7844 too"
		}
	}
	checks = append(checks, edge)

	return append(checks, publicPortChecks(fd)...)
}

/*
listenerPathCheck dials the front-door listener from each running replica's
network namespace, which is the path every request through the tunnel takes.
A dial that times out is a drop: a host firewall, ufw's INPUT chain on the
first host that hit it. Entering a namespace needs root, so doctor run as a
user says it tested nothing rather than passing.
*/
func listenerPathCheck() check {
	c := check{Name: "replica to listener"}
	addr := frontdoor.ListenAddr()
	var reached []string
	tested := 0
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		pid, ok, err := replicaPID(i)
		if err != nil {
			c.Warn = true
			c.Detail = "not tested: Docker cannot be asked for the replicas (" + err.Error() + ")"
			return c
		}
		if !ok {
			continue
		}
		tested++
		err = dialFromReplica(pid, addr)
		switch {
		case err == nil:
			reached = append(reached, strconv.Itoa(i))
		case errors.Is(err, frontdoor.ErrNamespace):
			c.Warn = true
			c.Detail = "not tested: " + err.Error()
			if doctorEUID() != 0 {
				c.Detail += ". sudo bay doctor dials the listener from a replica"
			} else {
				c.Detail += ". The replica may have restarted meanwhile: run bay doctor again"
			}
			return c
		case isRefused(err) && !listenerAnswers(addr):
			c.Detail = "cloudflared " + strconv.Itoa(i) + " reaches " + addr + " but nothing listens there (" + err.Error() + "): Bay's front-door listener is down, see journalctl -u bay"
			return c
		default:
			// Silence, or a reset while the listener answers the host: a
			// host firewall dropping or rejecting it.
			c.Detail = "cloudflared " + strconv.Itoa(i) + " cannot reach " + addr + " (" + err.Error() + "): a host firewall drops or rejects it. " +
				"Bay adds the rule itself where ufw is installed, so restart Bay, or add it: " + frontdoor.UfwAllowCommand() +
				". Another firewall needs an input accept for " + frontdoor.Bridge + " to " + addr + " over TCP"
			return c
		}
	}
	if tested == 0 {
		c.Warn = true
		c.Detail = "not tested: no replica runs to dial from"
		return c
	}
	c.OK = true
	c.Detail = "cloudflared " + strings.Join(reached, " and ") + " reach " + addr + " from their own network namespace"
	return c
}

// listenerAnswers says the listener accepts a connection from the host's own
// namespace, where no firewall rule for the bridge applies.
func listenerAnswers(addr string) bool {
	conn, err := edgeDial("tcp", addr)
	if err != nil {
		return false
	}
	conn.Close()
	return true
}

// isRefused says a dial got an answer, a reset, rather than silence.
func isRefused(err error) bool {
	return errors.Is(err, syscall.ECONNREFUSED)
}

// publicPortChecks warns for 80 and 443 answering on a public interface.
func publicPortChecks(fd *connector.FrontDoor) []check {
	addrs := publicAddrs()
	if len(addrs) == 0 {
		return []check{{Name: "public 80/443", OK: true, Detail: "this host has no public address of its own (behind NAT): nothing to expose"}}
	}
	var answering []string
	for _, ip := range addrs {
		for _, port := range []int{80, 443} {
			if conn, err := edgeDial("tcp", net.JoinHostPort(ip, strconv.Itoa(port))); err == nil {
				conn.Close()
				answering = append(answering, net.JoinHostPort(ip, strconv.Itoa(port)))
			}
		}
	}
	c := check{Name: "public 80/443"}
	switch {
	case len(answering) == 0:
		c.OK, c.Detail = true, "nothing answers on "+strings.Join(addrs, ", ")
	case fd.PublicClosed():
		c.Warn = true
		c.Detail = strings.Join(answering, ", ") + " still answer, though Lore closed the public ports: another program holds them"
	default:
		c.Warn = true
		c.Detail = strings.Join(answering, ", ") + " still answer: the host is exposed until its public ports are closed in Lore, once every domain is adopted, then in the firewall"
	}
	return []check{c}
}

// publicInterfaceAddrs lists this host's public unicast addresses.
func publicInterfaceAddrs() []string {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var out []string
	for _, a := range addrs {
		ipNet, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		ip := ipNet.IP
		if !ip.IsGlobalUnicast() || ip.IsPrivate() || isCGNAT(ip) {
			continue
		}
		out = append(out, ip.String())
	}
	return out
}

// isCGNAT reports an address of 100.64.0.0/10, shared address space.
func isCGNAT(ip net.IP) bool {
	v4 := ip.To4()
	return v4 != nil && v4[0] == 100 && v4[1]&0xc0 == 64
}
