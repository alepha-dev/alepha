package main

import (
	"context"
	"errors"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"testing"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
)

// stubFrontDoorDoctor stands in for the replicas, the table, the edge and the
// host's interfaces, and restores them after the test.
func stubFrontDoorDoctor(t *testing.T, ready []frontdoor.Readiness, installed bool, answering map[string]bool, addrs []string) {
	t.Helper()
	probe, inst, dial, pub, goos := frontdoor.ReadyProbe, frontDoorInstalled, edgeDial, publicAddrs, frontDoorGOOS
	pid, from, euid := replicaPID, dialFromReplica, doctorEUID
	t.Cleanup(func() {
		frontdoor.ReadyProbe, frontDoorInstalled, edgeDial, publicAddrs, frontDoorGOOS = probe, inst, dial, pub, goos
		replicaPID, dialFromReplica, doctorEUID = pid, from, euid
	})
	// Every replica runs, and reaches the listener from its namespace.
	replicaPID = func(i int) (int, bool, error) { return 1000 + i, true, nil }
	doctorEUID = func() int { return 1000 }
	dialFromReplica = func(int, string) error { return nil }
	frontDoorGOOS = "linux"
	// Keyed by replica number, 1-based like the real probe: a probe of
	// replica 0 (the gateway's address) fails the test.
	frontdoor.ReadyProbe = func(_ context.Context, i int) frontdoor.Readiness {
		if i < 1 || i > len(ready) {
			t.Errorf("doctor probed replica %d, which does not exist", i)
			return frontdoor.Readiness{}
		}
		return ready[i-1]
	}
	frontDoorInstalled = func(context.Context) (bool, error) { return installed, nil }
	edgeDial = func(_, addr string) (net.Conn, error) {
		if answering[addr] {
			a, b := net.Pipe()
			b.Close()
			return a, nil
		}
		return nil, errors.New("refused")
	}
	publicAddrs = func() []string { return addrs }
}

func saveFrontDoor(t *testing.T, fd *connector.FrontDoor) string {
	t.Helper()
	root := t.TempDir()
	if err := connector.NewStore(root).SaveWelcome(connector.Welcome{FrontDoor: fd}); err != nil {
		t.Fatal(err)
	}
	return root
}

func checkNamed(checks []check, name string) *check {
	for i := range checks {
		if checks[i].Name == name {
			return &checks[i]
		}
	}
	return nil
}

func TestDoctorFrontDoor(t *testing.T) {
	healthy := []frontdoor.Readiness{{Ready: true, Connections: 4}, {Ready: true, Connections: 4}}
	edge := "region1.v2.argotunnel.com:7844"

	t.Run("is skipped when the front door is none", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, nil, nil)
		if got := frontDoorChecks(saveFrontDoor(t, nil)); got != nil {
			t.Fatalf("checks = %+v", got)
		}
		if got := frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "none"})); got != nil {
			t.Fatalf("checks = %+v", got)
		}
	})

	t.Run("a healthy host passes every check", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true}, []string{"203.0.113.7"})
		checks := frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare", PublicListeners: "closed"}))
		for _, c := range checks {
			if !c.OK || c.Warn {
				t.Fatalf("check = %+v", c)
			}
		}
		if len(checks) != 6 {
			t.Fatalf("checks = %+v", checks)
		}
	})

	t.Run("a replica not ready, the table missing and the edge closed fail, each with the fix", func(t *testing.T) {
		stubFrontDoorDoctor(t, []frontdoor.Readiness{{Ready: true, Connections: 2}, {Err: errors.New("not ready (503)")}}, false, nil, nil)
		checks := frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"}))
		if c := checkNamed(checks, "cloudflared 2"); c == nil || c.OK || !strings.Contains(c.Detail, "bay runtimes update") {
			t.Fatalf("replica = %+v", c)
		}
		if c := checkNamed(checks, "cloudflared confinement"); c == nil || c.OK || !strings.Contains(c.Detail, frontdoor.TableName) {
			t.Fatalf("confinement = %+v", c)
		}
		if c := checkNamed(checks, "egress 7844"); c == nil || c.OK || !strings.Contains(c.Detail, "TCP and UDP") {
			t.Fatalf("egress = %+v", c)
		}
	})

	t.Run("80 or 443 answering on a public address is a warning, open or closed", func(t *testing.T) {
		answering := map[string]bool{edge: true, "203.0.113.7:443": true}
		stubFrontDoorDoctor(t, healthy, true, answering, []string{"203.0.113.7"})
		open := checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "public 80/443")
		if open == nil || !open.Warn || !strings.Contains(open.Detail, "exposed until its public ports are closed") {
			t.Fatalf("open = %+v", open)
		}
		closed := checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare", PublicListeners: "closed"})), "public 80/443")
		if closed == nil || !closed.Warn || !strings.Contains(closed.Detail, "another program") {
			t.Fatalf("closed = %+v", closed)
		}
	})

	t.Run("a host with no public address of its own exposes nothing", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true}, nil)
		c := checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "public 80/443")
		if c == nil || !c.OK || !strings.Contains(c.Detail, "behind NAT") {
			t.Fatalf("check = %+v", c)
		}
	})

	t.Run("a front door on a host that is not Linux fails and says why", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, nil, nil)
		frontDoorGOOS = "darwin"
		checks := frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"}))
		if len(checks) != 1 || checks[0].OK || !strings.Contains(checks[0].Detail, "Linux only") {
			t.Fatalf("checks = %+v", checks)
		}
	})

	t.Run("a replica the host firewall drops fails, though the table is in place", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true}, nil)
		var dialled []string
		dialFromReplica = func(pid int, addr string) error {
			dialled = append(dialled, strconv.Itoa(pid)+">"+addr)
			return &net.OpError{Op: "dial", Err: os.ErrDeadlineExceeded}
		}
		checks := frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"}))
		if c := checkNamed(checks, "cloudflared confinement"); c == nil || !c.OK {
			t.Fatalf("confinement = %+v", c)
		}
		c := checkNamed(checks, "replica to listener")
		if c == nil || c.OK || c.Warn || !strings.Contains(c.Detail, "ufw allow in on bay-cfd0") {
			t.Fatalf("path = %+v", c)
		}
		if strings.Join(dialled, ",") != "1001>10.254.254.1:7880" {
			t.Fatalf("dialled %v", dialled)
		}
	})

	t.Run("a refusal is the listener down, unless the host reaches it: then a firewall rejects", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true}, nil)
		dialFromReplica = func(int, string) error { return &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED} }
		c := checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || c.OK || !strings.Contains(c.Detail, "listener is down") {
			t.Fatalf("path = %+v", c)
		}
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true, "10.254.254.1:7880": true}, nil)
		dialFromReplica = func(int, string) error { return &net.OpError{Op: "dial", Err: syscall.ECONNREFUSED} }
		c = checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || c.OK || !strings.Contains(c.Detail, "drops or rejects") {
			t.Fatalf("path = %+v", c)
		}
	})

	t.Run("doctor as a user, or no replica running, tests nothing and says so", func(t *testing.T) {
		stubFrontDoorDoctor(t, healthy, true, map[string]bool{edge: true}, nil)
		dialFromReplica = func(int, string) error { return frontdoor.ErrNamespace }
		c := checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || !c.Warn || !strings.Contains(c.Detail, "sudo bay doctor") {
			t.Fatalf("path = %+v", c)
		}
		doctorEUID = func() int { return 0 }
		c = checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || !c.Warn || !strings.Contains(c.Detail, "again") {
			t.Fatalf("path as root = %+v", c)
		}
		replicaPID = func(int) (int, bool, error) { return 0, false, nil }
		c = checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || !c.Warn || !strings.Contains(c.Detail, "no replica runs") {
			t.Fatalf("path = %+v", c)
		}
		replicaPID = func(int) (int, bool, error) { return 0, false, errors.New("permission denied") }
		c = checkNamed(frontDoorChecks(saveFrontDoor(t, &connector.FrontDoor{Mode: "cloudflare"})), "replica to listener")
		if c == nil || !c.Warn || !strings.Contains(c.Detail, "Docker cannot be asked") {
			t.Fatalf("path = %+v", c)
		}
	})
}
