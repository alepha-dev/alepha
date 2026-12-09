package main

import (
	"errors"
	"io"
	"log/slog"
	"net"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
)

func supportedProbe() frontDoorProbe {
	ok := func() error { return nil }
	return frontDoorProbe{goos: "linux", euid: func() int { return 0 }, docker: ok, nft: ok}
}

var cloudflare = &connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "t1"}

func TestTheFrontDoorIsReadFromTheCachedWelcomeAtBoot(t *testing.T) {
	root := t.TempDir()
	if cachedFrontDoor(root) != nil {
		t.Fatal("no welcome yet reads as no front door")
	}
	if err := connector.NewStore(root).SaveWelcome(connector.Welcome{Slug: "ovh-1", FrontDoor: cloudflare}); err != nil {
		t.Fatal(err)
	}
	if fd := cachedFrontDoor(root); !fd.Cloudflare() || fd.TunnelID != "t1" {
		t.Fatalf("cached front door %+v", fd)
	}
}

func TestOpenFrontDoorCreatesTheNetworkThenListensOnTheGatewayOnly(t *testing.T) {
	var order []string
	s := &server{frontDoor: cloudflare, frontDoorProbe: supportedProbe()}
	ln, err := s.openFrontDoor(func(network, addr string) (net.Listener, error) {
		order = append(order, "listen "+addr)
		return net.Listen("tcp", "127.0.0.1:0")
	}, func() error {
		order = append(order, "network")
		return nil
	})
	if err != nil || ln == nil {
		t.Fatalf("listener not opened: %v", err)
	}
	ln.Close()
	if len(order) != 2 || order[0] != "network" || order[1] != "listen "+frontdoor.ListenAddr() {
		t.Fatalf("the network must exist before the listener binds its gateway: %v", order)
	}
}

func TestOpenFrontDoorOpensNothingWithoutACloudflareFrontDoor(t *testing.T) {
	s := &server{frontDoorProbe: supportedProbe()}
	ln, err := s.openFrontDoor(func(string, string) (net.Listener, error) {
		t.Fatal("nothing may listen without a front door")
		return nil, nil
	}, func() error { t.Fatal("no network without a front door"); return nil })
	if ln != nil || err != nil {
		t.Fatalf("%v %v", ln, err)
	}
}

func TestOpenFrontDoorSaysWhyItDidNotOpen(t *testing.T) {
	s := &server{frontDoor: cloudflare, frontDoorProbe: frontDoorProbe{goos: "darwin", euid: func() int { return 0 }}}
	if _, err := s.openFrontDoor(nil, nil); err == nil || err.Error() != "front door not opened: the front door runs on Linux only" {
		t.Fatalf("got %v", err)
	}
	s = &server{frontDoor: cloudflare, frontDoorProbe: supportedProbe()}
	_, err := s.openFrontDoor(nil, func() error { return errors.New("pool overlaps") })
	if err == nil || err.Error() != "front door not opened: pool overlaps" {
		t.Fatalf("got %v", err)
	}
}

func TestAFrontDoorChangeReloadsBayOnlyWhenTheListenerSetChanges(t *testing.T) {
	var reloads atomic.Int32
	s := &server{
		root:           filepath.Join(t.TempDir()),
		log:            slog.New(slog.NewTextHandler(io.Discard, nil)),
		watchFrontDoor: true, upgradeMode: upgradeHandoff,
		frontDoorReload: func() error { reloads.Add(1); return nil },
	}
	// Same set (none, then an absent front door): nothing.
	s.frontDoorChanged(nil)
	s.frontDoorChanged(&connector.FrontDoor{Mode: connector.FrontDoorNone})
	// none to cloudflare: one reload, and a second welcome saying the same
	// while it runs asks for no other.
	s.frontDoorChanged(cloudflare)
	s.frontDoorChanged(cloudflare)
	eventuallyTrue(t, "one reload", func() bool { return reloads.Load() == 1 })
	time.Sleep(20 * time.Millisecond)
	if reloads.Load() != 1 {
		t.Fatalf("reloads %d", reloads.Load())
	}

	// A new tunnel id is a new token for the replicas, not a reload.
	booted := &server{log: s.log, watchFrontDoor: true, upgradeMode: upgradeHandoff, frontDoor: cloudflare,
		frontDoorReload: func() error { reloads.Add(1); return nil }}
	booted.frontDoorChanged(&connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "t2"})
	// Closing the public listeners is a reload.
	booted.frontDoorChanged(&connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "t1",
		PublicListeners: connector.PublicListenersClosed})
	eventuallyTrue(t, "a second reload", func() bool { return reloads.Load() == 2 })
}

func TestAFrontDoorChangeNeverReloadsABayThatCannotHandOver(t *testing.T) {
	called := false
	s := &server{log: slog.New(slog.NewTextHandler(io.Discard, nil)), watchFrontDoor: true, upgradeMode: upgradeRestart,
		frontDoorReload: func() error { called = true; return nil }}
	s.frontDoorChanged(cloudflare)
	time.Sleep(20 * time.Millisecond)
	if called {
		t.Fatal("a unit without the handoff drop-in must not be reloaded")
	}
	// Nor a Bay that is not `serve` (bay agent).
	agent := &server{log: s.log, upgradeMode: upgradeHandoff, frontDoorReload: func() error { called = true; return nil }}
	agent.frontDoorChanged(cloudflare)
	time.Sleep(20 * time.Millisecond)
	if called {
		t.Fatal("only serve watches the front door")
	}
}
