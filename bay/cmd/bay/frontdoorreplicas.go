package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/frontdoor"
	"github.com/alepha-dev/bay/internal/runner"
	"github.com/alepha-dev/bay/internal/runtimes"
)

/*
The `cloudflared` replicas of a Cloudflare front door (epic #E200, #Q4858).

Bay runs them as containers, not child processes: the socket handoff would
orphan or duplicate a child, while a container outlives a Bay restart and is
adopted like any app's (runner.Adoptable). Every change goes through one
reconcile, serialized: the front door from a welcome, a new token, a new image
from `bay runtimes update` or a Bay upgrade. Reconcile compares each replica's
container with the spec Bay would create now and recreates the ones that
differ, one at a time, waiting for each to answer ready before the next, so
the tunnel keeps a replica connected through a rotation or an update.

The confinement comes first: the nftables table is applied before any replica
starts, and a replica is never started while it cannot be.
*/

// replicaRunner is the part of the Docker runner the replicas use.
type replicaRunner interface {
	Start(spec runner.Spec) error
	Stop(key string, grace time.Duration) error
	Remove(key string, purge bool) error
	Running(key string) bool
	Adoptable(spec runner.Spec) string
}

// replicaSuperviseEvery is how often Bay checks its replicas still run.
const replicaSuperviseEvery = 30 * time.Second

// replicaReadyWait is how long a recreated replica gets to connect before
// the next one is touched anyway.
const replicaReadyWait = 90 * time.Second

type frontDoorReplicas struct {
	// work serializes reconcile and the token write, which can take minutes.
	// mu guards current, the front door of the latest welcome (which may be
	// ahead of the one Bay booted with), and lastErr, so the inventory never
	// waits on a rolling restart.
	work    sync.Mutex
	mu      sync.Mutex
	current *connector.FrontDoor

	run replicaRunner
	// dir holds the token: <root>/frontdoor, 0700 root, and in it the
	// directory the replicas mount.
	dir string
	// image is the replicas' image reference: the lock `bay runtimes update`
	// recorded, else the one this Bay release pins.
	image func() string

	ensureNetwork func() error
	nftApply      func(ctx context.Context) error
	nftRemove     func(ctx context.Context) error
	nftInstalled  func(ctx context.Context) (bool, error)
	// fwOpen and fwClose add and delete the host firewall's rule for the
	// listener (#Q4908); fwOpened says this process added it, so the
	// supervisor's every pass does not run ufw again. The marker file
	// (fwMarker) outlives a reboot, which the nftables table does not, so the
	// rule is deleted even when the front door went off while the host was
	// down, and a failed delete is tried again.
	fwOpen    func(ctx context.Context) error
	fwClose   func(ctx context.Context) error
	fwOpened  bool
	ready     func(ctx context.Context, i int) frontdoor.Readiness
	chown     func(path string, uid, gid int) error
	readyWait time.Duration
	pollEvery time.Duration

	// lastErr is what the last reconcile failed on, empty once one succeeds.
	lastErr string
	log     *slog.Logger
}

func newFrontDoorReplicas(root string, run replicaRunner, image func() string, ensureNetwork func() error, log *slog.Logger) *frontDoorReplicas {
	return &frontDoorReplicas{
		run:           run,
		dir:           filepath.Join(root, "frontdoor"),
		image:         image,
		ensureNetwork: ensureNetwork,
		nftApply:      frontdoor.Apply,
		nftRemove:     frontdoor.Remove,
		nftInstalled:  frontdoor.Installed,
		fwOpen:        frontdoor.OpenHostFirewall,
		fwClose:       frontdoor.CloseHostFirewall,
		ready:         func(ctx context.Context, i int) frontdoor.Readiness { return frontdoor.ReadyProbe(ctx, i) },
		chown:         os.Chown,
		readyWait:     replicaReadyWait,
		pollEvery:     time.Second,
		log:           log,
	}
}

// cloudflaredImage is the replicas' image: the recorded lock, else the pin.
func cloudflaredImage(locks func() map[string]string) func() string {
	return func() string {
		if ref := locks()[runtimes.Cloudflared.Tag]; ref != "" {
			return ref
		}
		return runtimes.Cloudflared.Ref()
	}
}

func (r *frontDoorReplicas) tokenDir() string { return filepath.Join(r.dir, "cloudflared") }
func (r *frontDoorReplicas) tokenPath() string {
	return filepath.Join(r.tokenDir(), frontdoor.TokenFile)
}
func (r *frontDoorReplicas) tunnelPath() string {
	return filepath.Join(r.dir, "tunnel")
}

// stored is the token on disk and the tunnel it belongs to; empty when none.
func (r *frontDoorReplicas) stored() (tunnelID, token string) {
	tunnel, err := os.ReadFile(r.tunnelPath())
	if err != nil {
		return "", ""
	}
	raw, err := os.ReadFile(r.tokenPath())
	if err != nil {
		return "", ""
	}
	return strings.TrimSpace(string(tunnel)), strings.TrimSpace(string(raw))
}

/*
Apply records the front door of a welcome or config and reconciles to it.
Called from the connector's goroutine, so the work runs on its own: a rolling
restart takes minutes and must not hold the connection.
*/
func (r *frontDoorReplicas) Apply(fd *connector.FrontDoor) {
	r.mu.Lock()
	r.current = fd
	r.mu.Unlock()
	go r.Reconcile(context.Background())
}

/*
Token writes a tunnel token, then reconciles: a token that differs from the
one on disk changes the replicas' spec (its serial), so they are recreated one
at a time.

The token lands in <root>/frontdoor/cloudflared/token, written to a temporary
file in the same directory and renamed over, owned by the replicas' user and
readable by it alone (0400), in a directory only that user can open (0500),
inside one only root can (0700). It is never logged, and the error returned
never quotes it.
*/
func (r *frontDoorReplicas) Token(ctx context.Context, tunnelID, token string) error {
	token = strings.TrimSpace(token)
	if tunnelID == "" || token == "" {
		return errors.New("a front-door token needs a tunnel id and a token")
	}
	r.mu.Lock()
	fd := r.current
	r.mu.Unlock()
	if !fd.Cloudflare() {
		return errors.New("the front door of this host is not cloudflare")
	}
	if fd.TunnelID != "" && fd.TunnelID != tunnelID {
		return fmt.Errorf("the token is for tunnel %s, this host runs %s", tunnelID, fd.TunnelID)
	}
	if err := r.writeToken(tunnelID, token); err != nil {
		return err
	}
	return r.Reconcile(ctx)
}

func (r *frontDoorReplicas) writeToken(tunnelID, token string) error {
	r.work.Lock()
	defer r.work.Unlock()
	if err := os.MkdirAll(r.dir, 0o700); err != nil {
		return fmt.Errorf("token directory: %w", err)
	}
	if err := os.Chmod(r.dir, 0o700); err != nil {
		return fmt.Errorf("token directory: %w", err)
	}
	// Writable for the time of the write only; 0500 once the token is in.
	dir := r.tokenDir()
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("token directory: %w", err)
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		return fmt.Errorf("token directory: %w", err)
	}
	defer os.Chmod(dir, 0o500)
	uid := frontdoor.ReplicaUID
	if err := r.chown(dir, uid, uid); err != nil {
		return fmt.Errorf("token directory: %w", err)
	}
	tmp, err := os.CreateTemp(dir, ".token-*")
	if err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	name := tmp.Name()
	defer os.Remove(name)
	if _, err := tmp.WriteString(token); err != nil {
		tmp.Close()
		return fmt.Errorf("token file: write failed")
	}
	if err := tmp.Close(); err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	if err := r.chown(name, uid, uid); err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	if err := os.Chmod(name, 0o400); err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	if err := os.Rename(name, r.tokenPath()); err != nil {
		return fmt.Errorf("token file: %w", err)
	}
	return os.WriteFile(r.tunnelPath(), []byte(tunnelID+"\n"), 0o600)
}

/*
Reconcile brings the replicas to the current front door.

  - Not `cloudflare`: every replica is stopped and removed, the nftables table
    and the token with them.
  - `cloudflare` without a token for its tunnel: nothing starts; the inventory
    says the token is missing, and Lore sends one after every welcome.
  - Otherwise the network and the table are put in place first (a failure
    stops here, no replica running unconfined), then each replica whose
    container is not the one Bay would create now is recreated and waited for.
*/
func (r *frontDoorReplicas) Reconcile(ctx context.Context) error {
	r.work.Lock()
	defer r.work.Unlock()
	r.mu.Lock()
	fd := r.current
	r.mu.Unlock()
	err := r.reconcile(ctx, fd)
	if err != nil {
		r.log.Error("front door replicas", "err", err)
	}
	r.mu.Lock()
	r.lastErr = ""
	if err != nil {
		r.lastErr = err.Error()
	}
	r.mu.Unlock()
	return err
}

func (r *frontDoorReplicas) reconcile(ctx context.Context, fd *connector.FrontDoor) error {
	if !fd.Cloudflare() {
		return r.stopAll(ctx)
	}
	tunnelID, token := r.stored()
	if token == "" || (fd.TunnelID != "" && tunnelID != fd.TunnelID) {
		return nil
	}
	if err := r.ensureNetwork(); err != nil {
		return fmt.Errorf("front-door network: %w", err)
	}
	if err := r.nftApply(ctx); err != nil {
		// Replicas already running are confined by a table that may be gone
		// or stale: they stop too, the token stays for the next try.
		if stopErr := r.stopReplicas(); stopErr != nil {
			r.log.Error("front door: stopping the replicas", "err", stopErr)
		}
		return fmt.Errorf("replicas stopped: the nftables table failed: %w", err)
	}
	// The host firewall's rule is reported, not fatal: the replicas still
	// start (they are confined either way), and the next pass tries again.
	var fwErr error
	if !r.fwOpened {
		// The marker goes first: a rule added with no marker would never be
		// deleted.
		if err := os.WriteFile(r.fwMarker(), nil, 0o600); err != nil {
			fwErr = fmt.Errorf("host firewall: %w", err)
		} else if err := r.fwOpen(ctx); err != nil {
			fwErr = fmt.Errorf("host firewall: the replicas may not reach the listener: %w", err)
		} else {
			r.fwOpened = true
		}
	}
	image := r.image()
	serial := frontdoor.TokenSerial(token)
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		spec := frontdoor.ReplicaSpec(i, image, r.tokenDir(), serial)
		why := r.run.Adoptable(spec)
		if why == "" {
			continue
		}
		r.log.Info("front door: starting replica", "replica", i, "reason", why)
		if err := r.run.Start(spec); err != nil {
			return fmt.Errorf("replica %d: %w", i, err)
		}
		if i < frontdoor.ReplicaCount {
			r.waitReady(ctx, i)
		}
	}
	return fwErr
}

// waitReady waits for replica i to hold a connection, up to readyWait. A
// replica that never connects is the inventory's to report; the next one is
// started anyway, since waiting forever would leave the tunnel on one.
func (r *frontDoorReplicas) waitReady(ctx context.Context, i int) {
	deadline := time.Now().Add(r.readyWait)
	for time.Now().Before(deadline) {
		if r.ready(ctx, i).Ready {
			return
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(r.pollEvery):
		}
	}
	r.log.Warn("front door: replica not ready in time", "replica", i, "wait", r.readyWait)
}

// stopReplicas stops and removes every replica, and nothing else.
func (r *frontDoorReplicas) stopReplicas() error {
	var errs []error
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		key := frontdoor.ReplicaKey(i)
		if err := r.run.Stop(key, 35*time.Second); err != nil {
			errs = append(errs, fmt.Errorf("replica %d: %w", i, err))
			continue
		}
		if err := r.run.Remove(key, false); err != nil {
			errs = append(errs, fmt.Errorf("replica %d: %w", i, err))
		}
	}
	return errors.Join(errs...)
}

/*
Supervise reconciles every interval while the front door is `cloudflare`:
the replicas run with no Docker restart policy, so a replica that exited is
started again here, after the table is applied again, and never before it.
*/
func (r *frontDoorReplicas) Supervise(ctx context.Context, every time.Duration) {
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			if r.Active() {
				_ = r.Reconcile(ctx)
			}
		}
	}
}

func (r *frontDoorReplicas) stopAll(ctx context.Context) error {
	var errs []error
	if err := r.stopReplicas(); err != nil {
		errs = append(errs, err)
	}
	if _, err := os.Stat(r.dir); err == nil {
		_ = os.Chmod(r.tokenDir(), 0o700)
		if err := os.RemoveAll(r.dir); err != nil {
			errs = append(errs, fmt.Errorf("token: %w", err))
		}
	}
	// Only a table that is there is removed: a host that never ran a front
	// door (or has no nft at all) has nothing to undo.
	if installed, err := r.nftInstalled(ctx); err == nil && installed {
		if err := r.nftRemove(ctx); err != nil {
			errs = append(errs, fmt.Errorf("nftables table: %w", err))
		}
	}
	// The host firewall's rule, whenever Bay added it, table or not.
	if _, err := os.Stat(r.fwMarker()); err == nil {
		if err := r.fwClose(ctx); err != nil {
			errs = append(errs, fmt.Errorf("host firewall: %w", err))
		} else {
			r.fwOpened = false
			_ = os.Remove(r.fwMarker())
		}
	}
	return errors.Join(errs...)
}

// fwMarker says Bay added the host firewall's rule: beside the token's
// directory, which stopAll removes first, not in it.
func (r *frontDoorReplicas) fwMarker() string { return r.dir + ".firewall" }

// Active says the front door is `cloudflare`, so the replicas should run.
func (r *frontDoorReplicas) Active() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.current.Cloudflare()
}

// replicaStatus is what the inventory reports of the replicas.
type replicaStatus struct {
	err         string
	token       bool
	running     int
	ready       int
	connections int
}

// Status reads the replicas for the inventory: never the token, only
// whether one is in place for the tunnel.
func (r *frontDoorReplicas) Status(ctx context.Context) replicaStatus {
	r.mu.Lock()
	fd := r.current
	st := replicaStatus{err: r.lastErr}
	r.mu.Unlock()
	tunnelID, token := r.stored()
	st.token = token != "" && fd != nil && (fd.TunnelID == "" || tunnelID == fd.TunnelID)
	for i := 1; i <= frontdoor.ReplicaCount; i++ {
		if !r.run.Running(frontdoor.ReplicaKey(i)) {
			continue
		}
		st.running++
		if rd := r.ready(ctx, i); rd.Ready {
			st.ready++
			st.connections += rd.Connections
		}
	}
	return st
}
