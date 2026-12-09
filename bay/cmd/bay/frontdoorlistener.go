package main

import (
	"fmt"
	"net"
	"net/http"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
)

/*
The front-door listener (epic #E200, #Q4857).

`bay serve` opens its listeners once, at start, through the socket handoff.
The front door decides which: the front-door listener while it is
`cloudflare`, and 80 and 443 until its public listeners are closed (#Q4874).
So the front door is read at boot from the cached welcome, before Lore has
answered, and a welcome or config that changes the listener set reloads Bay
through the SIGHUP handoff: the successor opens the new set and this process
drains. Nothing is opened or closed in place.
*/

// listenFunc is the handoff's Listen.
type listenFunc func(network, addr string) (net.Listener, error)

// listenerSet is what decides which listeners Bay opens. The tunnel id is not
// part of it: a new tunnel is a new token for the replicas, not a reload.
type listenerSet struct {
	frontDoor    bool
	publicClosed bool
}

func listenerSetOf(fd *connector.FrontDoor) listenerSet {
	return listenerSet{frontDoor: fd.Cloudflare(), publicClosed: fd.PublicClosed()}
}

// cachedFrontDoor is the front door of the last welcome Lore sent, or nil.
func cachedFrontDoor(root string) *connector.FrontDoor {
	w, ok, err := connector.NewStore(root).LoadWelcome()
	if err != nil || !ok {
		return nil
	}
	return w.FrontDoor
}

/*
openFrontDoor creates the front-door network and opens the listener on its
gateway, when the cached front door is `cloudflare` and this Bay supports one.

Never fatal: a front door that cannot open leaves Bay serving what else it
serves, with the reason on the inventory (lastError), which is what Lore and
`bay doctor` show. The network goes first because the gateway address exists
only once Docker has made the bridge.
*/
func (s *server) openFrontDoor(listen listenFunc, ensureNetwork func() error) (net.Listener, error) {
	if !s.frontDoor.Cloudflare() {
		return nil, nil
	}
	probe := s.frontDoorProbe
	if probe.goos == "" {
		probe = defaultFrontDoorProbe()
	}
	if ok, why := probe.check(); !ok {
		return nil, fmt.Errorf("front door not opened: %s", why)
	}
	if err := ensureNetwork(); err != nil {
		return nil, fmt.Errorf("front door not opened: %w", err)
	}
	ln, err := listen("tcp", frontdoor.ListenAddr())
	if err != nil {
		return nil, fmt.Errorf("front door not opened: listen on %s: %w", frontdoor.ListenAddr(), err)
	}
	return ln, nil
}

// frontDoorServer is the http.Server of the front-door listener: the router,
// reached through its front-door handler, and never the HTTPS redirect.
func frontDoorServer(handler http.Handler) *http.Server {
	return &http.Server{Addr: frontdoor.ListenAddr(), Handler: handler}
}

/*
frontDoorChanged is called on every welcome and config. When the listener set
it asks for differs from the one this process opened, Bay reloads through the
handoff; the welcome cache already holds the new front door, so the successor
opens the right set.

A Bay that cannot hand over (no handoff drop-in) says so and keeps serving:
the next restart applies it.
*/
func (s *server) frontDoorChanged(fd *connector.FrontDoor) {
	s.frontDoorMu.Lock()
	before := s.frontDoorLive
	s.frontDoorLive = fd
	s.frontDoorMu.Unlock()
	s.releaseAdopted(before, fd)
	if !s.watchFrontDoor {
		return
	}
	s.frontDoorMu.Lock()
	want := listenerSetOf(fd)
	have := listenerSetOf(s.frontDoor)
	if want == have || s.frontDoorReloading {
		s.frontDoorMu.Unlock()
		return
	}
	s.frontDoorReloading = true
	s.frontDoorMu.Unlock()
	if s.upgradeMode != upgradeHandoff {
		s.log.Warn("the front door changed; restart bay to apply it: this unit cannot hand over",
			"frontDoor", want.frontDoor, "publicClosed", want.publicClosed)
		return
	}
	s.log.Info("the front door changed: reloading through the handoff",
		"frontDoor", want.frontDoor, "publicClosed", want.publicClosed)
	go func() {
		reload := s.frontDoorReload
		if reload == nil {
			reload = s.handOver
		}
		if err := reload(); err != nil {
			s.frontDoorMu.Lock()
			s.frontDoorReloading = false
			s.frontDoorMu.Unlock()
		}
	}()
}

/*
publicListeners decides the public listeners Bay opens (#Q4874): the plain one
(80) and, under --tls, the TLS one (443) with its certificate manager. A front
door that closed the public ports opens neither, whatever the flags say.
*/
func publicListeners(fd *connector.FrontDoor, tls bool) (plain, withTLS bool) {
	if fd.PublicClosed() {
		return false, false
	}
	return true, tls
}

// liveFrontDoor is the front door as Lore last said it.
func (s *server) liveFrontDoor() *connector.FrontDoor {
	s.frontDoorMu.Lock()
	defer s.frontDoorMu.Unlock()
	return s.frontDoorLive
}

// adopted reports whether the front door adopted domain (#Q4874): Bay holds no
// certificate for it.
func (s *server) adopted(domain string) bool {
	return s.liveFrontDoor().Adopted(domain)
}

// publicClosed reports whether the front door closed the public ports, as Lore
// last said: what a deploy is judged against, before the reload that closes
// them lands.
func (s *server) publicClosed() bool {
	return s.liveFrontDoor().PublicClosed()
}

/*
releaseAdopted stops the renewal of each domain the front door adopted since
before (#Q4874): its DNS is the tunnel's now, so an ACME challenge could only
fail, and the stored certificate is left to expire.
*/
func (s *server) releaseAdopted(before, after *connector.FrontDoor) {
	if s.tls == nil || !after.Cloudflare() {
		return
	}
	var fresh []string
	for _, d := range after.Domains {
		if !before.Adopted(d) {
			fresh = append(fresh, d)
		}
	}
	if len(fresh) == 0 {
		return
	}
	s.tls.Release(fresh)
	s.log.Info("front door adopted domains: their certificates are no longer renewed", "domains", fresh)
}

// setFrontDoorError records what last went wrong with the front door, for the
// inventory's lastError; empty clears it.
func (s *server) setFrontDoorError(msg string) {
	s.frontDoorMu.Lock()
	s.frontDoorErr = msg
	s.frontDoorMu.Unlock()
}

func (s *server) frontDoorError() string {
	s.frontDoorMu.Lock()
	defer s.frontDoorMu.Unlock()
	return s.frontDoorErr
}
