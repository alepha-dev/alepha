package main

import (
	"context"
	"os"
	"os/exec"
	"runtime"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/runner"
)

/*
frontDoorSupport says whether this Bay can run a Cloudflare front door
(epic #E200), and when it cannot, the first condition that failed.

Every condition is needed by something concrete: Linux and root for the
nftables table that confines `cloudflared` and for the listener bound to a
Docker bridge's gateway; Docker for the replicas; the `nft` binary for the
table. Lore refuses to turn the front door on for a host that does not say
yes, and shows the reason.
*/
type frontDoorProbe struct {
	goos   string
	euid   func() int
	docker func() error
	nft    func() error
}

func defaultFrontDoorProbe() frontDoorProbe {
	return frontDoorProbe{
		goos: runtime.GOOS,
		euid: os.Geteuid,
		docker: func() error {
			_, err := runner.NewDocker("")
			return err
		},
		nft: func() error {
			_, err := exec.LookPath("nft")
			return err
		},
	}
}

func (p frontDoorProbe) check() (bool, string) {
	if p.goos != "linux" {
		return false, "the front door runs on Linux only"
	}
	if p.euid() != 0 {
		return false, "bay is not running as root"
	}
	if err := p.docker(); err != nil {
		return false, "docker is not reachable"
	}
	if err := p.nft(); err != nil {
		return false, "the nft binary is missing: install nftables"
	}
	return true, ""
}

// frontDoorState is the inventory's front-door block: whether this Bay can run
// one, and what it is running.
func (s *server) frontDoorState(ctx context.Context) *connector.FrontDoorState {
	probe := s.frontDoorProbe
	if probe.goos == "" {
		probe = defaultFrontDoorProbe()
	}
	supported, why := probe.check()
	state := &connector.FrontDoorState{Supported: supported, Unsupported: why, LastError: s.frontDoorError()}
	var replicas replicaStatus
	if s.replicas != nil {
		replicas = s.replicas.Status(ctx)
		if state.LastError == "" {
			state.LastError = replicas.err
		}
	}
	if fd := s.frontDoor; fd.Cloudflare() {
		state.Mode = fd.Mode
		state.TunnelID = fd.TunnelID
		state.Token = replicas.token
		state.Replicas = replicas.running
		state.ReplicasReady = replicas.ready
		state.Connections = replicas.connections
		state.PublicListeners = connector.PublicListenersOpen
		if fd.PublicClosed() {
			state.PublicListeners = connector.PublicListenersClosed
		}
	}
	return state
}
