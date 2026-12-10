package main

import (
	"context"
	"fmt"
	"log/slog"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/state"
)

/*
cmdAgent runs Bay as a normal user (#Q4002, jobs since #Q4640): the Lore
connection, the host gauge and, while the host's switch is on, agent jobs run
as that same user. Nothing else.

It is for a machine Bay does not deploy apps on, reached as a plain user: a
desktop, a Mac, a support account. So, where `serve` binds the proxy, may
start ACME on 80 and 443, opens the control socket and needs Docker, `agent`
does none of it:

  - no listener at all, public or local: it only dials out to Lore;
  - no Docker, no root: its state is a directory the user owns, by default
    under their home;
  - it runs the job commands (`job-run`, `job-cancel`, `job-message`,
    `job-workspace-remove`, `jobs-limits`) while the welcome frame's
    `jobsAllowed` is on, exactly as the root daemon does, and `upgrade`
    always (built-in for every connected Bay, #Q4934), which replaces its
    binary and exits for its supervisor to start it again; every other
    command (a deploy, anything that needs root) is refused here, on the
    machine, whatever its kind. The inventory says `mode: user`. With jobs
    off it reports stats and watched units and still accepts upgrades.

Enrol it with `bay connector set --root <the same root> <lore> <secret>`, run
before or while it runs: the client re-reads the connector file on every
dial, so a running agent picks the secret up at its next attempt.
*/
func cmdAgent(args []string) error {
	if err := checkFlags(args, nil, map[string]bool{"--root": true}); err != nil {
		return err
	}
	root, _ := resolveRoot(args, agentDefaultRoot())
	root, err := filepath.Abs(root)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(root, 0o700); err != nil {
		return fmt.Errorf("create %s: %w", root, err)
	}
	// An empty state.json is what makes the directory a Bay root, so the
	// `bay connector set --root` an operator runs next accepts it.
	if _, err := state.Open(filepath.Join(root, "state.json")); err != nil {
		return err
	}

	log := slog.New(slog.NewTextHandler(os.Stdout, &slog.HandlerOptions{Level: slog.LevelInfo}))
	log.Info("bay agent: runs as this user, jobs when Lore allows them, no listener, no deploys", "root", root, "version", version)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	client, _ := newAgentClient(root, log)
	client.Run(ctx)
	return nil
}

// agentDefaultRoot is where an agent keeps its state when nothing names one:
// the installer's root for root, the user's own state directory otherwise,
// since the whole point is a machine where the support account is not root.
func agentDefaultRoot() string {
	if os.Geteuid() == 0 {
		return installerRoot
	}
	// Where install.sh puts it (BAY_USER=1, macOS), when it did.
	if home, err := os.UserHomeDir(); err == nil {
		installed := filepath.Join(home, ".local", "share", "bay", "data")
		if _, err := os.Stat(filepath.Join(installed, "state.json")); err == nil {
			return installed
		}
	}
	if dir := os.Getenv("XDG_STATE_HOME"); dir != "" {
		return filepath.Join(dir, "bay")
	}
	if home, err := os.UserHomeDir(); err == nil {
		return filepath.Join(home, ".local", "state", "bay")
	}
	return defaultRoot
}

/*
supervisedMode is how `bay agent` can be upgraded from Lore: `supervised`
when the unit or LaunchAgent install.sh wrote starts it, which sets
BAY_SUPERVISED=1 and starts it again once it exits; `manual` otherwise. An
environment variable a terminal or another service also sets (INVOCATION_ID,
XPC_SERVICE_NAME) would make a Bay run by hand exit on an upgrade with
nothing to start it again.
*/
func supervisedMode() string {
	if os.Getenv("BAY_SUPERVISED") == "1" {
		return upgradeSupervised
	}
	return "manual"
}

// newAgentClient is the connection an agent runs: the host gauge, and the
// executor that takes job commands and upgrades and refuses the rest.
func newAgentClient(root string, log *slog.Logger) (*connector.Client, *agentHandler) {
	srv := &server{root: root, log: log, upgradeMode: supervisedMode()}
	acts := newActions(srv)
	handler := &agentHandler{log: log, acts: acts}
	client := &connector.Client{
		Store:   connector.NewStore(root),
		Status:  connector.NewStatus(),
		Log:     log,
		Handler: handler,
		Gauge:   connector.HostGauge(root),
		// A monitor reports what happened as well as what is: a watched unit
		// that failed at 3am is an event, spooled until Lore takes it.
		Events:      connector.NewEventSpool(root, 0),
		Units:       connector.SystemctlUnits,
		Version:     version,
		Mode:        connector.ModeUser,
		UpgradeMode: srv.upgradeMode,
	}
	acts.kick = client.KickInventory
	acts.sendFrame = client.Send
	acts.generation = client.Generation
	acts.restartSelf = func() {
		// After the ack: the executor sends it once this returns.
		go func() {
			time.Sleep(2 * time.Second)
			log.Info("bay agent exits for its supervisor to start the new binary")
			os.Exit(0)
		}()
	}
	return client, handler
}

/*
agentHandler is the executor of `bay agent` (#Q4640): the job commands and
the upgrade go to the same executor the root daemon runs, which checks the
host's switches; everything else is acknowledged `failed` at once, decided
here, machine-side, so a Lore that sends a deploy anyway (a bug, an old Lore,
a stolen sink) still changes nothing.
*/
type agentHandler struct {
	log  *slog.Logger
	acts *actions
}

// agentCommands are the commands `bay agent` runs.
var agentCommands = map[actionKind]bool{
	actionJobRun: true, actionJobCancel: true, actionJobMessage: true,
	actionJobWorkspaceRemove: true, actionJobsLimits: true, actionUpgrade: true,
}

func (h *agentHandler) Welcome(w connector.Welcome) { h.acts.Welcome(w) }

func (h *agentHandler) Command(ctx context.Context, cmd connector.Command, send func(connector.Ack) error) {
	if !agentCommands[actionKind(cmd.Kind)] {
		reason := fmt.Sprintf("this bay runs as a user (bay agent): it runs jobs and nothing that needs root, %q refused", cmd.Kind)
		h.log.Warn("lore command refused", "command", cmd.ID, "kind", cmd.Kind, "reason", reason)
		_ = send(connector.NewAck(cmd.ID, "failed", "", reason))
		return
	}
	h.acts.Command(ctx, cmd, send)
}

// Inventory is the host and its jobs, no app, no stack. The client stamps
// the host block from the gauge and the mode.
func (h *agentHandler) Inventory(ctx context.Context) (connector.Inventory, bool) {
	inv := connector.Inventory{Apps: []connector.InventoryApp{}}
	inv.Jobs = h.acts.jobs.inventory(ctx)
	return inv, true
}
