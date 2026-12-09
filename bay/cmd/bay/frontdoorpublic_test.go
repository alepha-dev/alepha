package main

import (
	"io"
	"log/slog"
	"strings"
	"testing"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/stack"
)

var closedFrontDoor = &connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "t1",
	PublicListeners: connector.PublicListenersClosed}

// TestAClosedFrontDoorRefusesARawTCPPort pins #Q4874: Bay is the authority on
// what it opens, and a host behind its front door opens no public port.
func TestAClosedFrontDoorRefusesARawTCPPort(t *testing.T) {
	s := &server{log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	s.frontDoorChanged(closedFrontDoor)
	for flag, x := range map[string]stack.XLore{
		"x-lore.tcp": {TCP: 8883},
		"x-lore.tls": {TCP: 8883, TLS: true},
	} {
		_, err := s.stackTCP("broker", "production", map[string]stack.XLore{"mqtt": x}, nil)
		if err == nil || !strings.Contains(err.Error(), flag) || !strings.Contains(err.Error(), "front door") {
			t.Fatalf("%s: want a refusal naming the flag and the front door, got %v", flag, err)
		}
	}
}

// TestAdoptedDomainsFollowTheLatestWelcome pins #Q4874: which domains Bay
// holds no certificate for is what Lore last said, from the welcome on, and
// only a cloudflare front door adopts anything.
func TestAdoptedDomainsFollowTheLatestWelcome(t *testing.T) {
	s := &server{log: slog.New(slog.NewTextHandler(io.Discard, nil))}
	if s.adopted("app.example.com") || s.publicClosed() {
		t.Fatal("a Bay with no front door adopts nothing and closes nothing")
	}
	s.frontDoorChanged(&connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "t1",
		Domains: []string{"App.Example.com"}})
	if !s.adopted("app.example.com") || s.adopted("other.example.com") {
		t.Fatal("adopted domains read wrong")
	}
	s.frontDoorChanged(&connector.FrontDoor{Mode: connector.FrontDoorNone, Domains: []string{"app.example.com"}})
	if s.adopted("app.example.com") {
		t.Fatal("a front door back to none must give the domains back to Bay's certificates")
	}
}

// TestClosedPublicPortsOpenNeither80Nor443 pins #Q4874's phase 2: no plain
// listener, no TLS listener and so no certificate manager, while phase 1 (a
// front door with its public ports open) keeps both.
func TestClosedPublicPortsOpenNeither80Nor443(t *testing.T) {
	for _, c := range []struct {
		fd           *connector.FrontDoor
		tls          bool
		plain, withT bool
	}{
		{nil, true, true, true},
		{cloudflare, true, true, true},
		{cloudflare, false, true, false},
		{closedFrontDoor, true, false, false},
		{&connector.FrontDoor{Mode: connector.FrontDoorNone, PublicListeners: connector.PublicListenersClosed}, true, true, true},
	} {
		plain, withTLS := publicListeners(c.fd, c.tls)
		if plain != c.plain || withTLS != c.withT {
			t.Fatalf("%+v --tls=%v: got plain %v tls %v", c.fd, c.tls, plain, withTLS)
		}
	}
}
