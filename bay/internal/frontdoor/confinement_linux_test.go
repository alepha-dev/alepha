//go:build linux

package frontdoor

import (
	"context"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/runner"
)

/*
The confinement on a real kernel (#Q4858): the front-door network, the
nftables table, and a container at a replica's address probing what it can
reach. Only the front-door listener answers; another port of the host, a
private address and a public address on any port but 7844 and 53 do not.

Needs root, the nft binary, a Docker daemon whose network namespace this
process shares (`./test-linux.sh` runs with the host's network and
NET_ADMIN), so it skips anywhere else unless BAY_REQUIRE_DOCKER says it must
run.
*/
func TestAReplicaReachesTheListenerAndNothingElseOnTheHostOrTheLAN(t *testing.T) {
	d := requireConfinementHost(t)
	ctx := context.Background()
	if err := d.EnsureBridgeNetwork(Network, Bridge, Subnet, Gateway); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.RemoveNetwork(Network) })
	if err := Apply(ctx); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = Remove(ctx) })
	if ok, err := Installed(ctx); !ok || err != nil {
		t.Fatalf("table not installed: %v %v", ok, err)
	}

	// The listener, and another port of the host on every address.
	listener := listenOrSkip(t, ListenAddr())
	other := listenOrSkip(t, "0.0.0.0:7881")
	for _, ln := range []net.Listener{listener, other} {
		srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })}
		go func() { _ = srv.Serve(ln) }()
		t.Cleanup(func() { _ = srv.Close() })
	}

	probes := []struct {
		name, target string
		open         bool
	}{
		{"the listener", net.JoinHostPort(Gateway, "7880"), true},
		{"another port of the host on the gateway", net.JoinHostPort(Gateway, "7881"), false},
		{"the host on Docker's default bridge", "172.17.0.1:7881", false},
		{"a public address on 443", "1.1.1.1:443", false},
	}
	script := ""
	for _, p := range probes {
		host, port, _ := net.SplitHostPort(p.target)
		script += "if nc -w 3 " + host + " " + port + " </dev/null; then echo 'OPEN " + p.target + "'; else echo 'SHUT " + p.target + "'; fi; "
	}
	script += "echo DONE; sleep 600"

	spec := runner.Spec{Key: "_frontdoor/confinement-test", Sandbox: runner.Container{
		Image:       "busybox:1.37",
		Cmd:         []string{"sh", "-c", script},
		Network:     Network,
		IPv4Address: ReplicaAddress(1),
		DNS:         Resolvers,
	}}
	if err := d.Start(spec); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = d.Remove(spec.Key, false) })

	out := waitForLog(t, d, spec.Key, "DONE", 60*time.Second)
	for _, p := range probes {
		want := "SHUT " + p.target
		if p.open {
			want = "OPEN " + p.target
		}
		if !strings.Contains(out, want) {
			t.Errorf("%s: want %q in\n%s", p.name, want, out)
		}
	}

	// The control: the same probe without the table reaches the host's other
	// port, so what shut it above is the table and not the setup.
	if err := Remove(ctx); err != nil {
		t.Fatal(err)
	}
	_ = d.Remove(spec.Key, false)
	if err := d.Start(spec); err != nil {
		t.Fatal(err)
	}
	out = waitForLog(t, d, spec.Key, "DONE", 60*time.Second)
	if want := "OPEN " + net.JoinHostPort(Gateway, "7881"); !strings.Contains(out, want) {
		t.Fatalf("without the table the host's other port must answer, or the spec proves nothing: want %q in\n%s", want, out)
	}
}

func requireConfinementHost(t *testing.T) *runner.Docker {
	t.Helper()
	skip := func(why string) {
		if os.Getenv("BAY_REQUIRE_DOCKER") == "1" && os.Geteuid() == 0 {
			t.Fatalf("BAY_REQUIRE_DOCKER=1 as root, but %s", why)
		}
		t.Skip(why)
	}
	if os.Geteuid() != 0 {
		skip("not root")
	}
	if _, err := exec.LookPath("nft"); err != nil {
		skip("no nft binary")
	}
	d, err := runner.NewDocker("")
	if err != nil {
		skip("no Docker daemon: " + err.Error())
	}
	return d
}

func listenOrSkip(t *testing.T, addr string) net.Listener {
	t.Helper()
	var ln net.Listener
	var err error
	// The gateway address appears once Docker has made the bridge.
	for i := 0; i < 50; i++ {
		if ln, err = net.Listen("tcp", addr); err == nil {
			return ln
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatalf("listen %s: %v (this process must share the daemon's network namespace)", addr, err)
	return nil
}

func waitForLog(t *testing.T, d *runner.Docker, key, marker string, wait time.Duration) string {
	t.Helper()
	deadline := time.Now().Add(wait)
	var text string
	for time.Now().Before(deadline) {
		lines, _, _ := d.Logs(key, 50)
		var b strings.Builder
		for _, l := range lines {
			b.WriteString(l.Raw)
			b.WriteString("\n")
		}
		text = b.String()
		if strings.Contains(text, marker) {
			return text
		}
		time.Sleep(500 * time.Millisecond)
	}
	t.Fatalf("no %q from the probe container in %s:\n%s", marker, wait, text)
	return ""
}
