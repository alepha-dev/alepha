package connector

import (
	"context"
	"io"
	"log/slog"
	"sync/atomic"
	"testing"
	"time"
)

/*
Nothing goes out on a new connection ahead of hello (#Q5019).

Lore closes a socket whose first frame is anything else. The session used to
publish the socket to Send, and start the stats loop, before writing hello: a
stats push on a kick left over from the previous session's welcome then won
the race, Lore hung up, and a reconnect logged a second outage.

The clock is the hook: the session reads it once the socket is open, so a send
from inside it is a sender that fires at that very instant, every time.
*/
func TestNothingGoesOutOnANewConnectionAheadOfHello(t *testing.T) {
	lore := newFakeLore(t)
	store := NewStore(t.TempDir())
	if err := store.Set(Config{Sink: lore.sink(), Secret: clientSecret}); err != nil {
		t.Fatal(err)
	}
	client := &Client{Store: store, Status: NewStatus(), Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
		MinBackoff: time.Millisecond, MaxBackoff: 2 * time.Millisecond}
	var sent atomic.Bool
	client.Now = func() time.Time {
		if client.Generation() > 0 && !sent.Load() {
			if client.Send(map[string]string{"type": "stats"}) == nil {
				sent.Store(true)
			}
		}
		return time.Now()
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { client.Run(ctx); close(done) }()
	t.Cleanup(func() { cancel(); <-done })

	s := lore.session(t)
	if first := s.frame(t); first["type"] != "hello" {
		t.Fatalf("the first frame on a connection must be hello, got %v", first)
	}
	// The welcome reads the clock again, so the eager sender gets its frame
	// out now: this proves it fired, and only after hello.
	s.send(t, welcomeFrame())
	if next := s.frame(t); next["type"] != "stats" {
		t.Fatalf("the eager sender's frame must follow hello, got %v", next)
	}
}
