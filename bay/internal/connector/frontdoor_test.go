package connector

import (
	"bytes"
	"context"
	"errors"
	"os"
	"strings"
	"sync"
	"testing"
)

// tokenTakingHandler is an executor that takes tunnel tokens.
type tokenTakingHandler struct {
	*recordingHandler
	take func(tunnelID, token string) error
}

func (h *tokenTakingHandler) FrontDoorToken(_ context.Context, tunnelID, token string) error {
	return h.take(tunnelID, token)
}

const fakeTunnelToken = "eyJ0IjoiZmFrZSJ9-not-a-real-token"

func tokenFrame() map[string]any {
	return map[string]any{
		"type": FrontDoorTokenFrame, "id": "2d4f6a8c-1b3e-4d5f-8a7b-9c0d1e2f3a4b",
		"tunnelId": "tunnel-1", "token": fakeTunnelToken,
	}
}

func TestClientHandsTheTunnelTokenToTheExecutorAndAcks(t *testing.T) {
	var mu sync.Mutex
	var got []string
	logs := &syncBuffer{}
	f := newClientFixture(t, fixtureOptions{configured: true, logs: logs, frontDoorToken: func(tunnelID, token string) error {
		mu.Lock()
		got = append(got, tunnelID+"="+token)
		mu.Unlock()
		return nil
	}})
	s := f.lore.session(t)
	_ = s.frame(t) // hello
	welcome := welcomeFrame()
	welcome["frontDoor"] = map[string]any{"mode": "cloudflare", "tunnelId": "tunnel-1"}
	s.send(t, welcome)
	s.send(t, tokenFrame())

	var ack map[string]any
	for ack == nil {
		frame := s.frame(t)
		if frame["type"] == FrontDoorAckFrame {
			ack = frame
		}
	}
	if ack["status"] != "done" || ack["id"] != "2d4f6a8c-1b3e-4d5f-8a7b-9c0d1e2f3a4b" || ack["tunnelId"] != "tunnel-1" {
		t.Fatalf("expected a done ack for the token, got %v", ack)
	}
	mu.Lock()
	if len(got) != 1 || got[0] != "tunnel-1="+fakeTunnelToken {
		t.Fatalf("the executor did not get the token as sent: %v", got)
	}
	mu.Unlock()

	// The welcome cache holds the front door and never the token.
	w, ok, err := f.store.LoadWelcome()
	if err != nil || !ok || !w.FrontDoor.Cloudflare() || w.FrontDoor.TunnelID != "tunnel-1" {
		t.Fatalf("the welcome cache must hold the front door: %+v %v", w, err)
	}
	raw, err := os.ReadFile(f.store.welcomePath())
	if err != nil {
		t.Fatal(err)
	}
	if bytes.Contains(raw, []byte(fakeTunnelToken)) {
		t.Fatal("the token must never reach the welcome cache")
	}
	if strings.Contains(logs.String(), fakeTunnelToken) {
		t.Fatal("the token must never be logged")
	}
}

func TestClientRefusesATokenWithNoFrontDoorAndNeverEchoesIt(t *testing.T) {
	// A monitor-only Bay, or one whose executor takes no token.
	f := newClientFixture(t, fixtureOptions{configured: true})
	s := f.lore.session(t)
	_ = s.frame(t)
	s.send(t, tokenFrame())
	ack := s.frame(t)
	if ack["type"] != FrontDoorAckFrame || ack["status"] != "failed" ||
		!strings.Contains(ack["reason"].(string), "front door") {
		t.Fatalf("a token nobody takes must be refused with a reason, got %v", ack)
	}

	// A handler whose error quotes the token: the ack carries it redacted.
	g := newClientFixture(t, fixtureOptions{configured: true, frontDoorToken: func(_, token string) error {
		return errors.New("could not write " + token)
	}})
	gs := g.lore.session(t)
	_ = gs.frame(t)
	gs.send(t, tokenFrame())
	ack = gs.frame(t)
	if ack["status"] != "failed" || strings.Contains(ack["reason"].(string), fakeTunnelToken) {
		t.Fatalf("a failure must never quote the token, got %v", ack)
	}
}

func TestFrontDoorReadsNoneWhenAbsent(t *testing.T) {
	var none *FrontDoor
	if none.Cloudflare() || none.PublicClosed() {
		t.Fatal("an absent front door is none")
	}
	open := &FrontDoor{Mode: FrontDoorCloudflare}
	if !open.Cloudflare() || open.PublicClosed() {
		t.Fatal("a cloudflare front door starts with its public listeners open")
	}
	if (&FrontDoor{Mode: FrontDoorNone, PublicListeners: PublicListenersClosed}).PublicClosed() {
		t.Fatal("only a cloudflare front door can close its public listeners")
	}
}
