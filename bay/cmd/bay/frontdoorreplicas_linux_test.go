//go:build linux

package main

import (
	"context"
	"io"
	"log/slog"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
	"github.com/alepha-dev/bay/internal/runner"
	"github.com/alepha-dev/bay/internal/runtimes"
)

/*
The pinned cloudflared image, run by the replica manager on a real daemon
(#Q4858): it starts as its own user, finds the token file through the
read-only mount, and reads it. The token is not a real one, so cloudflared
refuses it; what matters is that it got that far, rather than failing to open
the file, which is what a wrong owner or mode would do.
*/
func TestTheRealImageReadsItsTokenThroughTheMount(t *testing.T) {
	if os.Geteuid() != 0 {
		t.Skip("not root: the token is handed to the replicas' user")
	}
	d, err := runner.NewDocker("")
	if err != nil {
		if os.Getenv("BAY_REQUIRE_DOCKER") == "1" {
			t.Fatalf("BAY_REQUIRE_DOCKER=1 but %v", err)
		}
		t.Skip("no Docker daemon")
	}
	root := daemonVisibleDir(t)
	r := newFrontDoorReplicas(root, d, func() string { return runtimes.Cloudflared.Ref() },
		func() error {
			return d.EnsureBridgeNetwork(frontdoor.Network, frontdoor.Bridge, frontdoor.Subnet, frontdoor.Gateway)
		}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	// The table has its own spec (internal/frontdoor); readiness cannot come
	// with a token Cloudflare never issued.
	r.nftApply = func(context.Context) error { return nil }
	r.fwOpen = func(context.Context) error { return nil }
	r.fwClose = func(context.Context) error { return nil }
	r.readyWait = time.Second
	r.current = &connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "tun-test"}
	t.Cleanup(func() {
		r.current = &connector.FrontDoor{Mode: connector.FrontDoorNone}
		r.nftInstalled = func(context.Context) (bool, error) { return false, nil }
		_ = r.Reconcile(context.Background())
		_ = d.RemoveNetwork(frontdoor.Network)
	})

	if err := r.Token(context.Background(), "tun-test", "not-a-tunnel-token"); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(60 * time.Second)
	var text string
	for time.Now().Before(deadline) {
		lines, _, _ := d.Logs(frontdoor.ReplicaKey(1), 50)
		var b strings.Builder
		for _, l := range lines {
			b.WriteString(l.Raw + "\n")
		}
		text = strings.ToLower(b.String())
		if strings.Contains(text, "token is not valid") {
			break
		}
		time.Sleep(500 * time.Millisecond)
	}
	t.Logf("cloudflared said:\n%s", text)
	if strings.Contains(text, "permission denied") || strings.Contains(text, "no such file") {
		t.Fatalf("cloudflared could not read its token file:\n%s", text)
	}
	if !strings.Contains(text, "token is not valid") {
		t.Fatalf("cloudflared never parsed its token:\n%s", text)
	}
	if strings.Contains(text, "not-a-tunnel-token") {
		t.Fatalf("the token reached the container's log:\n%s", text)
	}
}

// daemonVisibleDir is a directory the daemon can bind-mount: under
// BAY_DOCKER_TESTDIR when the tests run in a container beside the daemon.
func daemonVisibleDir(t *testing.T) string {
	t.Helper()
	base := os.Getenv("BAY_DOCKER_TESTDIR")
	if base == "" {
		return t.TempDir()
	}
	if err := os.MkdirAll(base, 0o755); err != nil {
		t.Fatal(err)
	}
	dir, err := os.MkdirTemp(base, "frontdoor")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	return dir
}
