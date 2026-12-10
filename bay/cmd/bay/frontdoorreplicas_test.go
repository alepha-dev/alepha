package main

import (
	"context"
	"errors"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
	"github.com/alepha-dev/bay/internal/runner"
)

// fakeReplicaRunner records what the manager asks of Docker, and adopts a
// container whose spec hash is the one it was started with.
type fakeReplicaRunner struct {
	mu      sync.Mutex
	events  []string
	running map[string]string
}

func newFakeReplicaRunner() *fakeReplicaRunner {
	return &fakeReplicaRunner{running: map[string]string{}}
}

func (f *fakeReplicaRunner) log(e string) {
	f.mu.Lock()
	f.events = append(f.events, e)
	f.mu.Unlock()
}

func (f *fakeReplicaRunner) Start(spec runner.Spec) error {
	hash, err := runner.SpecHash(spec)
	if err != nil {
		return err
	}
	f.mu.Lock()
	f.running[spec.Key] = hash
	f.mu.Unlock()
	f.log("start " + spec.Key)
	return nil
}

func (f *fakeReplicaRunner) Stop(key string, _ time.Duration) error {
	f.mu.Lock()
	delete(f.running, key)
	f.mu.Unlock()
	f.log("stop " + key)
	return nil
}

func (f *fakeReplicaRunner) Remove(key string, _ bool) error {
	f.log("remove " + key)
	return nil
}

func (f *fakeReplicaRunner) Running(key string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	_, ok := f.running[key]
	return ok
}

func (f *fakeReplicaRunner) Adoptable(spec runner.Spec) string {
	hash, _ := runner.SpecHash(spec)
	f.mu.Lock()
	defer f.mu.Unlock()
	have, ok := f.running[spec.Key]
	switch {
	case !ok:
		return runner.NotRunning
	case have != hash:
		return runner.SpecChanged
	}
	return ""
}

func (f *fakeReplicaRunner) take() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := f.events
	f.events = nil
	return out
}

type replicaFixture struct {
	r     *frontDoorReplicas
	run   *fakeReplicaRunner
	nft   error
	image string
	// installed is what the fake `nft list` answers.
	installed bool
	chowned   []string
	// fw is what the fake host firewall answers; fwCalls what it was asked.
	fw      error
	fwCalls []string
}

func newReplicaFixture(t *testing.T) *replicaFixture {
	t.Helper()
	f := &replicaFixture{run: newFakeReplicaRunner(), image: "cloudflare/cloudflared:latest@sha256:aaa"}
	r := newFrontDoorReplicas(t.TempDir(), f.run, func() string { return f.image },
		func() error { f.run.log("network"); return nil },
		slog.New(slog.NewTextHandler(io.Discard, nil)))
	r.nftApply = func(context.Context) error {
		f.run.log("nft apply")
		if f.nft == nil {
			f.installed = true
		}
		return f.nft
	}
	r.nftRemove = func(context.Context) error { f.run.log("nft remove"); f.installed = false; return nil }
	r.nftInstalled = func(context.Context) (bool, error) { return f.installed, nil }
	r.fwOpen = func(context.Context) error { f.fwCalls = append(f.fwCalls, "open"); return f.fw }
	r.fwClose = func(context.Context) error { f.fwCalls = append(f.fwCalls, "close"); return nil }
	r.chown = func(path string, uid, gid int) error {
		if uid != frontdoor.ReplicaUID || gid != frontdoor.ReplicaUID {
			t.Errorf("chown %s to %d:%d", path, uid, gid)
		}
		f.chowned = append(f.chowned, filepath.Base(path))
		return nil
	}
	r.ready = func(_ context.Context, i int) frontdoor.Readiness {
		f.run.log("ready? " + frontdoor.ReplicaKey(i))
		return frontdoor.Readiness{Ready: true, Connections: 4}
	}
	r.pollEvery = time.Millisecond
	// The mounted directory is 0500, which only root may empty: reopen it so
	// the test's temporary directory can go.
	t.Cleanup(func() { _ = os.Chmod(r.tokenDir(), 0o700) })
	f.r = r
	return f
}

var cloudflareDoor = &connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "tun-1"}

func (f *replicaFixture) open(t *testing.T, fd *connector.FrontDoor) {
	t.Helper()
	f.r.mu.Lock()
	f.r.current = fd
	f.r.mu.Unlock()
}

func TestTheTokenIsAFileOnlyTheReplicasUserReads(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "secret-token\n"); err != nil {
		t.Fatal(err)
	}
	outer, err := os.Stat(f.r.dir)
	if err != nil || outer.Mode().Perm() != 0o700 {
		t.Fatalf("the token's outer directory must be 0700: %v %v", outer.Mode(), err)
	}
	inner, _ := os.Stat(f.r.tokenDir())
	if inner.Mode().Perm() != 0o500 {
		t.Fatalf("the mounted directory must be 0500: %v", inner.Mode())
	}
	file, _ := os.Stat(f.r.tokenPath())
	if file.Mode().Perm() != 0o400 {
		t.Fatalf("the token must be 0400: %v", file.Mode())
	}
	raw, _ := os.ReadFile(f.r.tokenPath())
	if string(raw) != "secret-token" {
		t.Fatalf("token file %q", raw)
	}
	if strings.Join(f.chowned, ",") != "cloudflared,"+filepath.Base(f.chowned[1]) || !strings.HasPrefix(f.chowned[1], ".token-") {
		t.Fatalf("the directory and the file go to the replicas' user before the rename: %v", f.chowned)
	}
	if entries, _ := os.ReadDir(f.r.tokenDir()); len(entries) != 1 {
		t.Fatalf("no temporary file is left behind: %v", entries)
	}
}

func TestTheTableGoesInBeforeAnyReplicaAndTheReplicasRollOneAtATime(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := f.run.take(); len(got) != 0 {
		t.Fatalf("no token, nothing starts: %v", got)
	}
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	want := []string{"network", "nft apply",
		"start " + frontdoor.ReplicaKey(1), "ready? " + frontdoor.ReplicaKey(1),
		"start " + frontdoor.ReplicaKey(2)}
	if got := f.run.take(); strings.Join(got, "|") != strings.Join(want, "|") {
		t.Fatalf("got %v\nwant %v", got, want)
	}

	// The same containers on the next reconcile, a Bay restart's: adopted.
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := f.run.take(); strings.Join(got, "|") != "network|nft apply" {
		t.Fatalf("adopted replicas are left running: %v", got)
	}

	// A rotated token, then a new image: both recreate one replica at a time.
	for _, change := range []func(){
		func() {
			if err := f.r.writeToken("tun-1", "token-b"); err != nil {
				t.Fatal(err)
			}
		},
		func() { f.image = "cloudflare/cloudflared:latest@sha256:bbb" },
	} {
		change()
		if err := f.r.Reconcile(context.Background()); err != nil {
			t.Fatal(err)
		}
		if got := f.run.take(); strings.Join(got, "|") != strings.Join(want, "|") {
			t.Fatalf("got %v\nwant %v", got, want)
		}
	}
}

func TestNoReplicaStartsWhenTheTableFails(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	f.nft = errors.New("nft: Operation not permitted")
	err := f.r.Token(context.Background(), "tun-1", "token-a")
	if err == nil || !strings.Contains(err.Error(), "nftables") {
		t.Fatalf("the table's failure is the answer: %v", err)
	}
	for _, e := range f.run.take() {
		if strings.HasPrefix(e, "start") {
			t.Fatalf("a replica started unconfined: %s", e)
		}
	}
	if st := f.r.Status(context.Background()); st.err == "" || st.running != 0 {
		t.Fatalf("the inventory says why: %+v", st)
	}
}

func TestRunningReplicasStopWhenTheTableFailsAndStartAgainOnceItHolds(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	f.run.take()

	// The table cannot be put back (flushed by hand, nft gone): the replicas
	// running under it stop, the token stays.
	f.nft = errors.New("nft: Operation not permitted")
	if err := f.r.Reconcile(context.Background()); err == nil {
		t.Fatal("the table's failure is the answer")
	}
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		if f.run.Running(frontdoor.ReplicaKey(i)) {
			t.Fatalf("replica %d kept running without its table", i)
		}
	}
	if _, token := f.r.stored(); token == "" {
		t.Fatal("the token is kept for the next try")
	}

	// Supervise's next tick, once nft works again: the table first, then
	// the replicas.
	f.nft = nil
	f.run.take()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { f.r.Supervise(ctx, time.Millisecond); close(done) }()
	deadline := time.Now().Add(2 * time.Second)
	for !f.run.Running(frontdoor.ReplicaKey(frontdoor.ReplicaCount)) && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	cancel()
	<-done
	got := f.run.take()
	if len(got) < 3 || got[1] != "nft apply" || got[2] != "start "+frontdoor.ReplicaKey(1) {
		t.Fatalf("the table goes in before a replica starts again: %v", got)
	}
}

func TestReplicasNeverRestartOnTheirOwn(t *testing.T) {
	spec := frontdoor.ReplicaSpec(1, "img", "/dir", "serial")
	if c, ok := spec.Sandbox.(runner.Container); !ok || !c.NoRestart {
		t.Fatal("a replica Docker restarts by itself would run before Bay applies the table")
	}
}

func TestNoneStopsTheReplicasAndRemovesTheTokenAndTheTable(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	f.run.take()
	f.open(t, &connector.FrontDoor{Mode: connector.FrontDoorNone})
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := strings.Join(f.run.take(), "|")
	for _, want := range []string{"stop " + frontdoor.ReplicaKey(1), "remove " + frontdoor.ReplicaKey(2), "nft remove"} {
		if !strings.Contains(got, want) {
			t.Fatalf("missing %q in %s", want, got)
		}
	}
	if _, err := os.Stat(f.r.dir); !os.IsNotExist(err) {
		t.Fatalf("the token outlived the front door: %v", err)
	}

	// A host that never ran one has no table to remove.
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(f.run.take(), "|"); strings.Contains(got, "nft remove") {
		t.Fatalf("removed a table that was not there: %s", got)
	}
}

func TestATokenIsRefusedForAnotherTunnelOrWithoutAFrontDoor(t *testing.T) {
	f := newReplicaFixture(t)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err == nil {
		t.Fatal("a token without a cloudflare front door must be refused")
	}
	f.open(t, cloudflareDoor)
	err := f.r.Token(context.Background(), "tun-2", "token-a")
	if err == nil || strings.Contains(err.Error(), "token-a") {
		t.Fatalf("refused, and the token never quoted: %v", err)
	}
	if _, statErr := os.Stat(f.r.tokenPath()); !os.IsNotExist(statErr) {
		t.Fatal("a refused token was written")
	}
}

func TestTheInventoryCountsReadyReplicasAndNeverTheToken(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	st := f.r.Status(context.Background())
	if !st.token || st.running != 2 || st.ready != 2 || st.connections != 8 || st.err != "" {
		t.Fatalf("%+v", st)
	}
	// A new tunnel whose token has not arrived yet: the old token is not its.
	f.open(t, &connector.FrontDoor{Mode: connector.FrontDoorCloudflare, TunnelID: "tun-2"})
	if st := f.r.Status(context.Background()); st.token {
		t.Fatal("the token of another tunnel reads as in place")
	}
}

func TestTheHostFirewallOpensOnceForTheListenerAndClosesWithTheTable(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	// The supervisor's next passes do not run ufw again.
	for range 2 {
		if err := f.r.Reconcile(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if strings.Join(f.fwCalls, ",") != "open" {
		t.Fatalf("calls = %v", f.fwCalls)
	}
	f.open(t, &connector.FrontDoor{Mode: connector.FrontDoorNone})
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	// Deleted once: nothing is left to delete.
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Join(f.fwCalls, ",") != "open,close" {
		t.Fatalf("calls = %v", f.fwCalls)
	}
	// On again: the rule goes back in.
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-b"); err != nil {
		t.Fatal(err)
	}
	if strings.Join(f.fwCalls, ",") != "open,close,open" {
		t.Fatalf("calls = %v", f.fwCalls)
	}
}

func TestAHostFirewallFailureIsReportedAndTheReplicasStillStart(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	f.fw = errors.New("ufw: exit status 1: ERROR: You need to be root to run this script")
	err := f.r.Token(context.Background(), "tun-1", "token-a")
	if err == nil || !strings.Contains(err.Error(), "host firewall") {
		t.Fatalf("err = %v", err)
	}
	if !f.run.Running(frontdoor.ReplicaKey(frontdoor.ReplicaCount)) {
		t.Fatal("the replicas are confined by the table either way, and start")
	}
	if st := f.r.Status(context.Background()); !strings.Contains(st.err, "host firewall") {
		t.Fatalf("the inventory says why: %+v", st)
	}
	// Tried again on the next pass, and the error clears once it holds.
	f.fw = nil
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Join(f.fwCalls, ",") != "open,open" {
		t.Fatalf("calls = %v", f.fwCalls)
	}
}

func TestTheHostFirewallRuleIsDeletedAfterARebootThatLostTheTable(t *testing.T) {
	f := newReplicaFixture(t)
	f.open(t, cloudflareDoor)
	if err := f.r.Token(context.Background(), "tun-1", "token-a"); err != nil {
		t.Fatal(err)
	}
	// A reboot: the table is gone, a new process knows nothing, and the
	// front door was turned off meanwhile.
	f.installed = false
	f.r.fwOpened = false
	f.open(t, &connector.FrontDoor{Mode: connector.FrontDoorNone})
	if err := f.r.Reconcile(context.Background()); err != nil {
		t.Fatal(err)
	}
	if strings.Join(f.fwCalls, ",") != "open,close" {
		t.Fatalf("calls = %v", f.fwCalls)
	}
	if _, err := os.Stat(f.r.fwMarker()); !os.IsNotExist(err) {
		t.Fatalf("marker left: %v", err)
	}
}
