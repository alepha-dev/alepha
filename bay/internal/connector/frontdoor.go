package connector

import (
	"context"
	"errors"
	"strings"
)

/*
The front door: how a host's HTTP apps reach the world (epic #E200, folio
#F1586 of the Alepha project).

`none` is Bay as it always was: it listens on 80 and 443 and manages its own
certificates. `cloudflare` is a Cloudflare Tunnel that Lore creates and Bay
runs: `cloudflared` dials out to Cloudflare and forwards to a listener only it
can reach.

Three pieces of wire, kept apart on purpose:

  - the mode and the tunnel id ride `welcome` and `config`, which Bay caches in
    connector-welcome.json and `bay connector show` prints, so they carry no
    secret;
  - the tunnel token comes in its own frame, `frontdoor-token`, which Bay
    writes to its token file and nowhere else, and answers with a
    `frontdoor-ack`;
  - what Bay can do and what its replicas are doing ride the inventory's host
    block, FrontDoorState.

Like every secret Lore sends Bay, the token rides inside the TLS websocket:
there is no second sealing.
*/

// Front-door modes, as Lore names them.
const (
	FrontDoorNone       = "none"
	FrontDoorCloudflare = "cloudflare"
)

// Public listener states (#Q4874): whether a front-door host still serves 80
// and 443 beside its tunnel.
const (
	PublicListenersOpen   = "open"
	PublicListenersClosed = "closed"
)

// FrontDoor is what Lore says about the host's front door, on every welcome
// and config. Absent from an older Lore, which reads as `none`.
type FrontDoor struct {
	Mode     string `json:"mode"`
	TunnelID string `json:"tunnelId,omitempty"`
	// PublicListeners is `open` (the default) or `closed`: once closed, the
	// host serves HTTP through its tunnel only (#Q4874).
	PublicListeners string `json:"publicListeners,omitempty"`
	// Domains lists the domains the front door adopted (#Q4873): their DNS is
	// the tunnel's, Cloudflare terminates their TLS, and Bay holds no
	// certificate for them from then on (#Q4874).
	Domains []string `json:"domains,omitempty"`
}

// Adopted reports whether domain is one the front door adopted.
func (f *FrontDoor) Adopted(domain string) bool {
	if !f.Cloudflare() {
		return false
	}
	for _, d := range f.Domains {
		if strings.EqualFold(d, domain) {
			return true
		}
	}
	return false
}

// Cloudflare reports whether the host's front door is a Cloudflare Tunnel.
// Nil reads as `none`.
func (f *FrontDoor) Cloudflare() bool {
	return f != nil && f.Mode == FrontDoorCloudflare
}

// PublicClosed reports whether a front-door host has closed its public
// listeners: no 80, no 443, no certificate. Only a `cloudflare` host can.
func (f *FrontDoor) PublicClosed() bool {
	return f.Cloudflare() && f.PublicListeners == PublicListenersClosed
}

// FrontDoorTokenFrame is the tunnel token, in its own frame. Never cached in
// the welcome file, never logged, never echoed in an error.
const FrontDoorTokenFrame = "frontdoor-token"

// FrontDoorAckFrame answers a token frame: `done` once the token file holds
// it, `failed` with a reason that never quotes the token.
const FrontDoorAckFrame = "frontdoor-ack"

// FrontDoorAck is Bay's answer to a token frame.
type FrontDoorAck struct {
	Type     string `json:"type"`
	ID       string `json:"id"`
	TunnelID string `json:"tunnelId,omitempty"`
	Status   string `json:"status"`
	Reason   string `json:"reason,omitempty"`
}

// FrontDoorTokenHandler is the part of a Handler that takes a tunnel token.
// Optional: a Handler that does not implement it refuses the frame, which is
// what a monitor-only Bay does.
type FrontDoorTokenHandler interface {
	FrontDoorToken(ctx context.Context, tunnelID, token string) error
}

// ErrNoFrontDoor is the refusal of a Bay that cannot run a front door.
var ErrNoFrontDoor = errors.New("this bay does not run a front door")

/*
FrontDoorState is the front door as the machine reports it, on the
inventory's host block.

Supported is true only when every condition holds: Linux, Bay running as root,
Docker reachable and the `nft` binary present. When it is false, Unsupported
names the first condition that failed, and Lore shows it rather than offering
to turn the front door on. Lore writes no DNS for a host that does not report
support, nor for one with no connected replica.
*/
type FrontDoorState struct {
	Supported   bool   `json:"supported"`
	Unsupported string `json:"unsupported,omitempty"`
	// Mode and TunnelID are what this Bay is running, which may lag what Lore
	// asked for by one reload.
	Mode     string `json:"mode,omitempty"`
	TunnelID string `json:"tunnelId,omitempty"`
	// Token says a token file is in place for TunnelID; never the token.
	Token bool `json:"token,omitempty"`
	// Replicas is how many `cloudflared` replicas Bay runs, ReplicasReady how
	// many answer ready on their metrics port, Connections how many
	// connections to Cloudflare they hold between them.
	Replicas      int    `json:"replicas,omitempty"`
	ReplicasReady int    `json:"replicasReady,omitempty"`
	Connections   int    `json:"connections,omitempty"`
	LastError     string `json:"lastError,omitempty"`
	// PublicListeners is `open` or `closed`: whether 80 and 443 are still
	// served beside the tunnel (#Q4874).
	PublicListeners string `json:"publicListeners,omitempty"`
}

// FrontDoorReader reports the front door for the inventory; nil reports none.
type FrontDoorReader func(ctx context.Context) *FrontDoorState
