package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/deploy"
	"github.com/alepha-dev/bay/internal/naming"
	"github.com/alepha-dev/bay/internal/stack"
	"github.com/alepha-dev/bay/internal/state"
)

/*
actionKind is the vocabulary Lore may speak to this machine, and it is closed.

This enum is the security boundary of the whole connector. Folio #64 killed
the first design because "a control channel to a VPS is root-equivalent";
that was about an inbound API exposing the CLI surface. Bay dialing out and
Lore pushing over that connection is a different thing only as long as the
capability ceiling is this set, not the channel: every action is a named
variant with typed fields, no action takes a free-form path, a shell command
or an argument list, and a name that is not here is refused and reported,
never passed through to anything.

`deploy` is already code execution as the app user, and `stack-deploy` runs
what a compose file asks for, devices and capabilities included, so on a
machine that accepts deploys a compromised Lore can reach the host. `upgrade`
is built-in for every connected Bay (#Q4934): it replaces Bay's own binary
with a newer release from the hardcoded repository, named by strict `x.y.z`
and nothing else, and never an older one (upgrade.go). The vocabulary bounds
the rest: on a machine that does not accept deploys (`DeployAllowed`, read
from the welcome frame), it can restart, stop, start and back up the
instances this machine already runs and read their logs, and cannot deploy
or remove apps.

Adding a variant is a decision about what a remote party may make this host
do. It belongs in this file, beside this comment, and nowhere else.
*/
type actionKind string

const (
	// actionRestart stops and starts one instance this Bay already runs,
	// exactly the sequence `bay env set` uses when a value changes.
	actionRestart actionKind = "restart"
	// actionDeploy fetches an artifact by digest and hands it to the deploy
	// path every other deploy goes through (#1622).
	actionDeploy actionKind = "deploy"
	// actionStop takes one instance out of service, durably: the intent is
	// persisted and the unit is disabled, so a reboot and a Bay upgrade both
	// leave it down. The way back is `start` or a deploy.
	//
	// ⚠️ The first verb here that can make a live site go dark from a click in
	// a browser. Everything else in this vocabulary either replaces a running
	// app with another running app, or asks a question.
	actionStop actionKind = "stop"
	// actionStart puts a stopped instance back, and is the way back from
	// `stop`: `restart` deliberately refuses an app nobody is running.
	actionStart actionKind = "start"
	// actionBackup takes the same snapshot `bay backup` takes: the database
	// Bay provisioned, and nothing else.
	actionBackup actionKind = "backup"
	// actionStackDeploy applies a stack revision: a bundle fetched by digest
	// like a deploy's artifact, or an earlier revision by number. It names a
	// stack environment and takes no path, no file and no command; the bundle
	// is validated as a `bay stack deploy` validates it.
	actionStackDeploy actionKind = "stack-deploy"
	// actionLogs answers a bounded tail of one instance's journal. The only
	// verb whose result is a payload rather than an ack, uploaded over the
	// pull seam.
	actionLogs actionKind = "logs"

	// The backup verbs below are each what a `bay` subcommand does, through
	// the same function; see backupactions.go. Reads (list, verify, probe)
	// answer a payload like `logs`; the two writes (policy, restore) are
	// refused while deployAllowed is off, like a deploy.

	// actionBackupsList answers the instance's backups, newest first.
	actionBackupsList actionKind = "backups-list"
	// actionBackupVerify test-restores one backup into a scratch directory.
	actionBackupVerify actionKind = "backup-verify"
	// actionTargetProbe asks whether the backup bucket answers right now.
	actionTargetProbe actionKind = "target-probe"
	// actionBackupPolicy sets or clears the instance's operator policy layer.
	actionBackupPolicy actionKind = "backup-policy"
	// actionRestore overwrites the live database with a backup, after taking
	// a pre-restore backup of it. The most destructive verb here: it needs a
	// reason, and a dry run says what it would replace without touching it.
	actionRestore actionKind = "restore"

	// actionRemove unregisters one instance and stops serving it, the way
	// `bay remove` does WITHOUT `--purge`: its database, uploads and `.env`
	// stay under the Bay root, so a deploy of the same name brings it back.
	// Refused while deployAllowed is off, like a deploy (folio #F1455 of the
	// Alepha project).
	//
	// ⚠️ There is no purge on the wire, and there must never be one. Deleting
	// a copy's data is the one thing here no backup can undo, so it stays a
	// command somebody runs on this host: `bay remove --purge`.
	actionRemove actionKind = "remove"
	// actionStackRemove takes a stack environment down and forgets it, the
	// way `bay stack destroy` does without `--purge`: its volumes, variables
	// and registry credentials are kept. Same switch, same rule on purge.
	actionStackRemove actionKind = "stack-remove"
	// actionJobRun runs one one-shot job to its end: an agent CLI in a
	// durable workspace (#Q3983, #Q4218, jobs.go). It carries nothing but
	// its id: the spec is pulled by that id and validated, and Bay builds the
	// command line itself. Refused unless the welcome frame said
	// `jobsAllowed`, held to the host's job limit, and never under the machine mutex.
	//
	// ⚠️ On the process runner a job has the jobs user's shell on this host,
	// so such a host does nothing else (jobs.go says why).
	actionJobRun actionKind = "job-run"
	// actionJobCancel stops the running job a `jobCommandId` names, by
	// killing its process group. Its own ack is `done`; the job's says
	// `cancelled`.
	actionJobCancel actionKind = "job-cancel"
	// actionJobMessage writes a member's message to the running job a
	// `jobCommandId` names (#Q4456), on an agent that reads messages while
	// it runs. Its ack says whether the job took it.
	actionJobMessage actionKind = "job-message"
	// actionJobWorkspaceRemove deletes a project's job workspace, or all of
	// them (#Q4218, workspaces.go): asked by Lore when a project is deleted
	// or a quest's build is done with. Refused while a job runs in it.
	actionJobWorkspaceRemove actionKind = "job-workspace-remove"
	// actionJobsLimits sets this host's lane widths in jobs.json, the
	// way `bay config jobs --max-jobs N --max-read-jobs N --max-chat-jobs N`
	// does (#Q4543, #Q4892, jobs.go): `maxJobs`, `maxReadJobs` and/or
	// `maxChatJobs`, each from 1 to maxJobsCeiling, and nothing else.
	// Held to no switch: it runs nothing, and the next job reads the file again.
	actionJobsLimits actionKind = "jobs-limits"
	// actionUpgrade replaces Bay's own binary with a released version and
	// hands over to it. Built-in for every connected Bay (#Q4934): not gated
	// on deployAllowed or jobsAllowed; what bounds it is in upgrade.go.
	actionUpgrade actionKind = "upgrade"
)

/*
actions is the executor behind the connection: what runs when Lore pushes a
command, and what is said back.

One action at a time on the whole machine, like a deploy: two concurrent
restarts of two apps would be fine, two of the same app would race for the
supervisor, and the serialisation is cheaper than telling them apart. Lore
holds the queue and redelivers, so nothing is lost by waiting.

Every action is idempotent by id through `connector.Outcomes`: a redelivered
id that already finished is re-acked from what was stored, never re-run.
*/
type actions struct {
	s        *server
	outcomes *connector.Outcomes
	mu       sync.Mutex

	welcomeMu sync.Mutex
	welcome   connector.Welcome

	// kick asks the connection to push a fresh inventory. Wired by
	// connectorLoop to the client that owns the socket, and nil everywhere
	// else - a CLI path with no connection has nothing to tell.
	kick func()

	// jobs holds the one job this machine may run at a time (jobs.go).
	jobs *jobs
	// lost is the jobs a restart killed, found at start and reported to Lore
	// on every welcome (joblost.go, #Q4915). Read-only once set.
	lost []string
	// sendFrame writes any frame on the connection, and generation counts
	// its connections: a job's log streamer needs both, and neither exists
	// on a CLI path with no connection.
	sendFrame  func(any) error
	generation func() uint64
	// restartSelf asks `bay agent` to exit once an upgrade's ack is out, so its
	// supervisor starts the new binary (#Q4640). Nil for the daemon, which
	// hands over instead.
	restartSelf func()

	// extras holds what a finished deploy says beside its status, by command
	// id, from the deploy to its terminal ack: its address (#Q3155), where
	// its APP_SECRET came from and its warning. A map rather than a fourth
	// return value on every action, since only a deploy has them.
	extras sync.Map
}

func newActions(s *server) *actions {
	outcomes, err := connector.OpenOutcomes(s.root)
	if err != nil {
		// Reported and started over: the cost of forgetting is one redelivered
		// action running again, the cost of refusing is a machine off the air.
		s.log.Warn("connector outcomes unreadable, starting empty", "err", err)
	}
	a := &actions{s: s, outcomes: outcomes, jobs: newJobs(s.root)}
	a.lost = a.recordLostJobs()
	return a
}

// Welcome keeps the latest switches Lore sent, for the actions that consult
// them (a deploy refuses itself while deployAllowed is off, #1622).
func (a *actions) Welcome(w connector.Welcome) {
	a.welcomeMu.Lock()
	a.welcome = w
	a.welcomeMu.Unlock()
	// A front door that changes the listener set reloads Bay (#E200); the
	// replicas follow it in place (#Q4858).
	a.s.frontDoorChanged(w.FrontDoor)
	if a.s.replicas != nil {
		a.s.replicas.Apply(w.FrontDoor)
	}
	// A welcome opens every connection: the jobs a restart killed are told
	// on each, until Lore has heard (#Q4915).
	if len(a.lost) > 0 && a.sendFrame != nil {
		go a.reportLostJobs(context.Background())
	}
}

/*
FrontDoorToken takes the tunnel token Lore sends after a welcome (#Q4858):
written to the replicas' token file, then the replicas reconciled to it. A Bay
that cannot run a front door refuses it, and the token goes nowhere.
*/
func (a *actions) FrontDoorToken(ctx context.Context, tunnelID, token string) error {
	if a.s.replicas == nil {
		return connector.ErrNoFrontDoor
	}
	probe := a.s.frontDoorProbe
	if probe.goos == "" {
		probe = defaultFrontDoorProbe()
	}
	if ok, why := probe.check(); !ok {
		return fmt.Errorf("%w: %s", connector.ErrNoFrontDoor, why)
	}
	return a.s.replicas.Token(ctx, tunnelID, token)
}

func (a *actions) latestWelcome() connector.Welcome {
	a.welcomeMu.Lock()
	defer a.welcomeMu.Unlock()
	return a.welcome
}

// Command runs one pushed command and acknowledges it.
//
// `running` is sent on pickup so Lore can tell a slow restart from a dead
// machine, then the terminal ack the moment the action finishes. A refusal
// decided before anything moves (an unknown kind) is acked terminal at once:
// there is nothing running to report.
func (a *actions) Command(ctx context.Context, cmd connector.Command, send func(connector.Ack) error) {
	log := a.s.log.With("command", cmd.ID, "kind", cmd.Kind, "app", cmd.App+"/"+cmd.Environment)
	// A Bay that has handed over waits for this before it closes the
	// connection, so the ack below is sent by the process that holds it.
	a.s.commands.Add(1)
	defer a.s.commands.Done()

	if prior, ok := a.outcomes.Get(cmd.ID); ok {
		// Redelivered after a lost ack: say again what happened, run nothing.
		log.Info("lore command redelivered, re-acking the stored outcome", "status", prior.Status)
		if actionKind(cmd.Kind) == actionJobRun {
			// A job whose log could not all reach Lore before it ended: the
			// tail goes first, then the ack that closes it.
			a.replayJobLog(ctx, cmd.ID)
		}
		ack := outcomeAck(prior)
		ack.ID = cmd.ID
		_ = send(ack)
		return
	}

	switch actionKind(cmd.Kind) {
	case actionRestart, actionDeploy, actionStop, actionStart, actionBackup, actionLogs, actionStackDeploy,
		actionBackupsList, actionBackupVerify, actionTargetProbe, actionBackupPolicy, actionRestore,
		actionRemove, actionStackRemove, actionUpgrade, actionJobRun, actionJobCancel, actionJobMessage, actionJobWorkspaceRemove,
		actionJobsLimits:
	default:
		// Refused and reported, never executed or passed through. The reason
		// names the vocabulary so the other side learns what this Bay speaks.
		reason := fmt.Sprintf("unknown action %q: this bay runs %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s and %s, nothing else",
			cmd.Kind, actionRestart, actionDeploy, actionStop, actionStart, actionBackup, actionLogs, actionStackDeploy,
			actionBackupsList, actionBackupVerify, actionTargetProbe, actionBackupPolicy, actionRestore,
			actionRemove, actionStackRemove, actionUpgrade, actionJobRun, actionJobCancel, actionJobMessage, actionJobWorkspaceRemove,
			actionJobsLimits)
		log.Warn("lore command refused", "reason", reason)
		a.finish(cmd.ID, "failed", "", reason, send)
		return
	}

	// Refused while this Bay hands over to its successor, and counted as work
	// a handoff must not start under (see handoff.go). Except the upgrade,
	// which IS a handoff: counted, it would refuse itself. It asks the same
	// question from the inside, and the machine mutex keeps it alone.
	if actionKind(cmd.Kind) != actionUpgrade {
		done, err := a.s.beginWork("the " + cmd.Kind + " command from Lore")
		if err != nil {
			log.Warn("lore command refused", "reason", err.Error())
			a.finish(cmd.ID, "failed", "", err.Error(), send)
			return
		}
		defer done()
	}

	if !a.outcomes.Begin(cmd.ID) {
		// Still running from an earlier delivery: it acks when it finishes.
		log.Info("lore command redelivered while still running")
		return
	}
	if err := send(connector.NewAck(cmd.ID, "running", "", "")); err != nil {
		log.Debug("could not ack running", "err", err)
	}

	log.Info("lore command started")
	var status, step, reason string
	switch actionKind(cmd.Kind) {
	case actionJobRun:
		// Outside the machine mutex, by rule: a 30-minute agent run must not
		// hold a deploy back. One job at a time is the jobs slot's rule.
		var extra connector.Extra
		status, step, reason, extra = a.jobRun(ctx, cmd)
		if extra.Job {
			a.extras.Store(cmd.ID, extra)
		}
	case actionJobCancel:
		status, step, reason = a.jobCancel(cmd, send)
	case actionJobMessage:
		status, step, reason = a.jobMessage(cmd)
	case actionJobWorkspaceRemove:
		// Outside the machine mutex like the jobs it cleans up after.
		status, step, reason = a.jobWorkspaceRemove(ctx, cmd)
	case actionJobsLimits:
		// A write of one small file: no deploy waits on it. `finish` then
		// pushes the inventory that carries the new widths.
		status, step, reason = a.jobsLimits(cmd)
	case actionBackup:
		// Outside the machine-wide mutex, deliberately. A snapshot, a verify
		// and an upload is minutes on a real database, and holding that lock
		// for it would queue an unrelated app's restart behind a backup.
		// `backupInstance` takes a per-instance lock the scheduler shares,
		// which is the overlap that actually matters.
		status, step, reason = a.backup(ctx, cmd)
	case actionLogs:
		// Outside it too, and for a plainer reason: this is a READ. A tail
		// asked for during a long deploy has to answer now, not after it.
		status, step, reason = a.logs(ctx, cmd)
	case actionBackupsList, actionBackupVerify, actionTargetProbe, actionBackupPolicy:
		// Reads, or a one-field write the store serialises: none of them
		// touches a running app, so none waits for a deploy elsewhere.
		status, step, reason = a.backupAction(ctx, cmd)
	case actionRestore:
		// Not under the machine mutex for the minutes it takes: the instance
		// claim refuses a restore during that app's deploy, which is the
		// overlap that matters, without queueing other apps behind it.
		status, step, reason = a.restore(ctx, cmd)
	default:
		status, step, reason = a.runExclusive(ctx, cmd, send)
	}
	if status == "done" {
		log.Info("lore command done")
	} else if status == connector.AckCancelled || status == connector.AckTimedOut {
		log.Info("lore job ended", "status", status, "reason", reason)
	} else {
		log.Warn("lore command failed", "step", step, "reason", reason)
	}
	a.finish(cmd.ID, status, step, reason, send)
}

/*
runExclusive runs one action with the machine-wide mutex held, and releases it
before anything is acked or pushed.

A function of its own so the unlock is a `defer` rather than a line somebody
has to remember after every return: an action that panics must still release
the machine. It also puts the ack and the inventory push OUTSIDE the mutex,
which matters because that mutex serialises every action on this host - pushing
an inventory while holding it would turn each push into a lock on the deploy
path.
*/
func (a *actions) runExclusive(ctx context.Context, cmd connector.Command, send func(connector.Ack) error) (status, step, reason string) {
	a.mu.Lock()
	defer a.mu.Unlock()
	switch actionKind(cmd.Kind) {
	case actionRestart:
		return a.restart(cmd)
	case actionDeploy:
		return a.deploy(ctx, cmd, send)
	case actionStop:
		return a.stop(cmd)
	case actionStart:
		return a.start(cmd)
	case actionStackDeploy:
		return a.stackDeploy(ctx, cmd, send)
	case actionRemove:
		return a.remove(cmd)
	case actionStackRemove:
		return a.stackRemove(cmd)
	case actionUpgrade:
		return a.upgrade(ctx, cmd, send)
	}
	// Unreachable: Command refuses an unknown kind before it ever takes the
	// lock. Said out loud rather than left as three empty strings, which would
	// ack `done` for an action nobody ran.
	return "failed", "", "this bay does not know how to run " + cmd.Kind
}

/*
finish records the terminal outcome, acks it, and asks for a fresh inventory.

Recorded first: an ack that cannot be sent is re-sent from the store on the
next delivery, and an outcome that was not stored would be run again instead.

The kick is last and is not part of the outcome. Every action that reaches here
may have changed what the console shows - a restart moves the uptime, a deploy
moves the release, a backup moves lastBackupAt - and the alternative is a page
that shows the old state for up to half an hour after the click that changed it.
*/
func (a *actions) finish(id, status, step, reason string, send func(connector.Ack) error) {
	extra := connector.Extra{}
	if held, ok := a.extras.LoadAndDelete(id); ok {
		h := held.(connector.Extra)
		if status == "done" {
			extra = h
		}
		// A job's exit code rides every terminal ack, a failed one most of
		// all, and so does its warning: a worktree kept with unpushed work.
		extra.ExitCode = h.ExitCode
		if h.Job {
			extra.Warning = h.Warning
			extra.Commit = h.Commit
			extra.Result, extra.ResultTruncated, extra.HasResult = h.Result, h.ResultTruncated, h.HasResult
			// What the run cost rides every terminal ack, a failed run's too:
			// it spent the tokens either way (#Q4293).
			extra.Totals = h.Totals
		}
	}
	out, err := a.outcomes.Finish(id, status, step, reason, extra, time.Now())
	if err != nil {
		a.s.log.Warn("could not persist a command outcome", "command", id, "err", err)
	}
	ack := connector.NewAck(id, out.Status, out.Step, out.Reason)
	ack.URL = out.URL
	ack.AppSecretSource = out.AppSecretSource
	ack.Warning = connector.CutWarning(out.Warning)
	ack.ExitCode = out.ExitCode
	ack.Commit = out.Commit
	ack.Result, ack.ResultTruncated = out.Result, out.ResultTruncated
	ack.Totals = out.Totals
	if err := send(ack); err != nil {
		a.s.log.Info("lore command outcome stored, ack deferred to the next delivery",
			"command", id, "err", err)
	}
	// Not from a process that has handed over: its inventory would say the
	// version it runs, a moment after its ack said the new one serves. The
	// successor pushes its own when it connects.
	if a.kick != nil && !a.s.isFrozen() {
		a.kick()
	}
}

/*
restart is `bay env set`'s own sequence, in-process, on the instance the
command names: hold requests, stop, start.

Refused with a reason rather than done loosely: an instance this Bay does not
have, a static site (no process to restart) and an app somebody stopped on
purpose are all reported failures. That last one matters most: whoever
stopped the app owns that decision, and a restart pushed from a dashboard is
not the command that reverses it.
*/
func (a *actions) restart(cmd connector.Command) (status, step, reason string) {
	key := cmd.App + "/" + cmd.Environment
	app, ok := a.s.store.Get(key)
	if !ok {
		return "failed", "", "unknown instance " + key + " on this bay"
	}
	if app.Static {
		return "failed", "", key + " is a static site: it has no process to restart"
	}
	if !a.s.runner.Running(key) {
		return "failed", "", key + " is not running; it was stopped on this host, and a restart does not reverse that - start it instead"
	}

	if err := a.s.restart(app); err != nil {
		return "failed", "restart", "the app did not come back up: " + err.Error()
	}
	return "done", "", ""
}

/*
stop takes the instance out of service, durably.

Through `stopInstance`, the same helper `bay stop` and the control route go
through, so the CLI, the socket and Lore cannot end up meaning three different
things by one word.

Stopping an already-stopped instance SUCCEEDS. `systemctl disable --now` exits
0 on an inactive unit and the child runner returns nil when nothing is running,
so the effect is idempotent for free - and a console that reported a failure
for reaching the state it asked for would be wrong about what it did.
*/
func (a *actions) stop(cmd connector.Command) (status, step, reason string) {
	if err := a.s.stopInstance(cmd.App + "/" + cmd.Environment); err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", ""
}

/*
start puts a stopped instance back.

⚠️ An instance that is already running is answered `done` without being
touched. `Systemd.Start` runs `systemctl restart`, so starting a healthy app
would bounce production in disguise; `startInstance` carries that rule.
*/
func (a *actions) start(cmd connector.Command) (status, step, reason string) {
	if err := a.s.startInstance(cmd.App + "/" + cmd.Environment); err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", ""
}

/*
remove unregisters the instance the command names and stops serving it, with
its data kept: `bay remove` without `--purge`, through the same function.

Refused, like a deploy, while the host does not accept deploys: Lore refuses
at enqueue, and a Lore-side bug must still not let a stats-only machine be
emptied from a browser.

An instance this Bay does not hold is answered `done`, saying so, for the reason
`stop` succeeds on a stopped app: the state asked for is reached, and a removal
Lore redelivers after a lost ack must not report a failure. A member of a stack
is refused instead: it goes with its stack environment, and removing it alone
would leave the stack's record naming a service that is gone.
*/
func (a *actions) remove(cmd connector.Command) (status, step, reason string) {
	if !a.latestWelcome().DeployAllowed {
		return "failed", "", "this host does not accept deploys, and so no removal either: its owner has not allowed them, and the welcome frame said so"
	}
	key := cmd.App + "/" + cmd.Environment
	if app, ok := a.s.store.Get(key); ok && app.Stack != "" {
		return "failed", "", key + " is a member of the stack " + app.Stack + "/" + cmd.Environment + "; remove the stack environment instead"
	}
	if err := a.s.notRestoring(key); err != nil {
		return "failed", "", err.Error()
	}
	out, err := a.s.removeInstance(key, false)
	if errors.Is(err, errUnknownApp) {
		return "done", "", key + " is not on this bay: nothing to remove"
	}
	if err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", fmt.Sprintf("removed %s; its data is kept at %s (delete it with `bay remove --purge` before removing, or by hand)", key, out.DataPath)
}

/*
stackRemove takes a stack environment down and forgets it, its volumes kept:
`bay stack destroy` without `--purge`, through the same function. Same switch
and same idempotence as remove.
*/
func (a *actions) stackRemove(cmd connector.Command) (status, step, reason string) {
	if !a.latestWelcome().DeployAllowed {
		return "failed", "", "this host does not accept deploys, and so no removal either: its owner has not allowed them, and the welcome frame said so"
	}
	name, env, err := stackKeyOf(cmd.Stack + "/" + cmd.Environment)
	if err != nil {
		return "failed", "", err.Error()
	}
	if _, ok := a.s.store.StackEnv(name, env); !ok {
		return "done", "", name + "/" + env + " is not on this bay: nothing to remove"
	}
	if _, err := a.s.destroyStack(name, env, false); err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", "removed " + name + "/" + env + "; its volumes, variables and registry credentials are kept (delete the volumes with `bay stack destroy --purge` before removing, or by hand)"
}

/*
backup takes the same snapshot `bay backup` takes, through the same function.

⚠️ The success reason says DATABASE, in words, and lists what is not covered.
Bay's README is emphatic about why: a backup covers the database and nothing
else, `storage/` and `.env` are never archived, and the worst failure of a
backup system is somebody believing it covers more than it does. A console
that said "backed up" and left it there would be manufacturing that belief.

A refusal (a static site, an app on a BYO database, no bucket configured) is a
`failed` ack with the reason, and records NO backup failure on the instance:
that field is for attempts, and a permanent wrong warning is how people learn
to ignore warnings.
*/
func (a *actions) backup(ctx context.Context, cmd connector.Command) (status, step, reason string) {
	key := cmd.App + "/" + cmd.Environment
	app, ok := a.s.store.Get(key)
	if !ok {
		return "failed", "", "unknown instance " + key + " on this bay"
	}
	out, err := a.s.backupInstanceAs(ctx, app, "console", cmd.Tag)
	if err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", fmt.Sprintf("database snapshot stored as %s (%d bytes); NOT covered: %s",
		out.Result.Key, out.Result.StoredBytes, strings.Join(out.NotBackedUp, "; "))
}

/*
deploy pulls the artifact the command names, verifies it, and hands it to the
deploy path every other deploy goes through.

Bay does not build and does not choose. The command names one artifact by
digest, there is no "latest" on this side, and the bytes and the secret set
are pulled from the sink by this command's id under the host secret. Three
digests must agree before anything is unpacked (the command's, the sink's
header, the bytes as they arrive); a mismatch is a reported failure that
leaves nothing on disk; and an artifact already held at that digest is not
downloaded again, which is what makes a redeploy and a rollback cheap.

The host's deploy switch is honoured here too, from the welcome frame and
before any fetch. Lore refuses at enqueue, and a Lore-side bug must still not
turn a stats-only machine into a deploy target.

A deploy is the one action with a progress story: `running` with the step as
each begins, then the terminal outcome. Secrets reach the instance env the way
`bay deploy --secrets-file` delivers them and nowhere else: never a log line,
never an ack.
*/
// instanceName is what a pushed deploy registers the copy under.
//
// ⚠️ It drives THREE things at once: the instance key `bay list` prints, the
// directory under `apps/`, and the default subdomain. Folding the project in
// therefore separates two Lore projects everywhere it matters - and would
// silently MOVE an existing copy if the caller started sending a project for
// one already deployed without it.
//
// `alepha platform` sends none, and keeps `<app>-<env>` exactly as before.
func instanceName(cmd connector.Command) string {
	// A member of a stack is named after its stack and service, so a Lore
	// deploy of one app service lands on the member the stack recorded.
	if cmd.Stack != "" && cmd.Service != "" {
		return state.MemberName(cmd.Stack, cmd.Service)
	}
	if cmd.Project == "" {
		return cmd.App
	}
	return cmd.Project + "-" + cmd.App
}

func (a *actions) deploy(ctx context.Context, cmd connector.Command, send func(connector.Ack) error) (status, step, reason string) {
	if !a.latestWelcome().DeployAllowed {
		return "failed", "", "this host does not accept deploys: its owner has not allowed them, and the welcome frame said so"
	}
	if cmd.Artifact == nil || len(cmd.Artifact.SHA256) != 64 {
		return "failed", "", connector.ErrNoArtifact.Error()
	}
	// Checked before anything is fetched: a list that cannot be served is
	// refused, never half-applied after a download.
	var domains []string
	if cmd.Domains != nil {
		var err error
		if domains, err = normalizeDomains(*cmd.Domains); err != nil {
			return "failed", "", err.Error()
		}
	}
	cfg, ok, err := connector.NewStore(a.s.root).Load()
	if err != nil || !ok {
		return "failed", "", "no connector is configured on this bay, so there is nothing to pull from"
	}
	progress := func(step string) { _ = send(connector.NewAck(cmd.ID, "running", step, "")) }
	client := &http.Client{Timeout: connector.FetchTimeout}

	want := strings.ToLower(cmd.Artifact.SHA256)
	dir := filepath.Join(a.s.root, "artifacts")
	dest := filepath.Join(dir, want+artifactSuffixes[0])
	// A host that has been here a while holds artifacts pulled before `alepha
	// pack` moved to zstd, under the old name. The bytes are identified by their
	// digest, not by their suffix, and `untar` sniffs the compression, so a hit
	// under either name is a hit.
	if held, ok := cachedArtifact(dir, want); ok {
		dest = held
	}
	if connector.ArtifactCached(dest, want) {
		a.s.log.Info("artifact already held, skipping the download", "command", cmd.ID, "sha256", want[:12])
	} else {
		step = "downloading"
		progress(step)
		if err := connector.PullArtifact(ctx, client, cfg, cmd.ID, want, dest, func() {
			step = "verifying"
			progress(step)
		}); err != nil {
			return "failed", step, err.Error()
		}
	}

	progress("deploying")
	secrets, err := connector.PullSecrets(ctx, client, cfg, cmd.ID)
	if err != nil {
		return "failed", "deploying", "could not pull the secret set: " + err.Error()
	}
	candidate, lore, err := a.appSecretCandidate(ctx, client, cfg, cmd)
	if err != nil {
		return "failed", "deploying", err.Error()
	}
	secretsFile, err := a.writeSecretsFile(secrets)
	if err != nil {
		return "failed", "deploying", err.Error()
	}
	if secretsFile != "" {
		// Ours, and plaintext. The deploy consumes a file it can read as secrets;
		// one it refuses unread is left for whoever wrote it.
		defer os.Remove(secretsFile)
	}
	out, derr := a.s.deployArtifact(ctx, deployArtifactOptions{
		Artifact: dest, Name: instanceName(cmd), Env: cmd.Environment,
		// Empty keeps the stored list (deploy.Run), which is what an absent
		// `domains` means.
		Domains:     domains,
		SecretsFile: secretsFile,
		// A console deploy pushes an artifact, which carries no backup policy.
		KeepBackupPolicy:   true,
		AppSecretCandidate: candidate,
		Slice:              cmd.Runtime,
	})
	if derr != nil {
		return "failed", "deploying", derr.Error()
	}
	a.s.log.Info("lore deploy served", "command", cmd.ID, "release", out.Result.Release)
	// Before the terminal ack, which `finish` sends once this returns: Lore
	// answers the escrow only while the command is sent or running.
	a.escrowAppSecret(ctx, client, cfg, cmd, out.Result.App, lore)
	extra := connector.Extra{AppSecretSource: out.AppSecret}
	if domain := out.Result.App.Domain(); domain != "" {
		// The address `bay deploy` prints, for the terminal ack (#Q3155).
		extra.URL = "https://" + domain + "/"
	}
	// The deploy's warning (an empty database, a key minted over restored
	// data), which reached nobody on a Lore deploy before it rode the ack.
	extra.Warning, _ = out.Restore["warning"].(string)
	a.extras.Store(cmd.ID, extra)
	a.pruneArtifacts(dir, keepArtifacts)
	return "done", "", ""
}

/*
appSecretCandidate asks Lore for the APP_SECRET it holds for the copy this
command deploys, before anything is provisioned.

An instance with a key of its own asks for the hash only: Lore's key is never
used over the instance's (a mismatch is reported back by the escrow, not
fixed here). An instance without one asks for the value, which goes to the
deploy as a candidate in memory, after the snapshot in precedence: a snapshot
restored in the same deploy still replaces it.

A 404 is an older Lore: no candidate, the deploy mints as before. Any other
failure fails the deploy before it provisions, because a key minted over an
answer Bay could not read would then replace Lore's row, the only copy of
the real one.
*/
func (a *actions) appSecretCandidate(ctx context.Context, client *http.Client, cfg connector.Config, cmd connector.Command) (string, loreSecret, error) {
	instance := filepath.Join(a.s.root, "apps", naming.Instance(instanceName(cmd), cmd.Environment))
	current, err := deploy.ReadAppSecret(instance)
	if err != nil {
		return "", loreSecret{}, fmt.Errorf("could not read the instance's APP_SECRET: %w", err)
	}
	ans, supported, err := connector.PullAppSecret(ctx, client, cfg, cmd.ID, current == "")
	if err != nil {
		return "", loreSecret{}, fmt.Errorf("could not ask Lore for the app's APP_SECRET, so the deploy stops before minting one: %w", err)
	}
	lore := loreSecret{supported: supported, sha256: ans.SHA256}
	if current != "" || ans.Value == "" {
		return "", lore, nil
	}
	if err := deploy.CheckAppSecret(ans.Value); err != nil {
		return "", loreSecret{}, fmt.Errorf("the APP_SECRET Lore holds for this copy cannot be an instance's key (%v), so the deploy stops before minting one", err)
	}
	a.s.log.Info("the instance has no APP_SECRET; Lore holds one for this copy", "command", cmd.ID)
	return ans.Value, lore, nil
}

/*
escrowAppSecret sends Lore the key the instance now runs on, when the hash
Lore answered before the deploy is missing or differs, so Lore's row is the
running key and a rebuilt host gets it back. Every instance deployed before
this existed has a key Lore never saw: its first deploy sends it.

Never while the instance is under RestorePending: its key may still be
replaced by the restore that clears the hold, and Lore must not be given a
key the snapshot is about to supersede. The deploy after the restore sends
it.

A send that fails is a warning, never a failed deploy: the app is already up,
and the next deploy finds the hash still different and sends again.
*/
func (a *actions) escrowAppSecret(ctx context.Context, client *http.Client, cfg connector.Config, cmd connector.Command, app state.App, lore loreSecret) {
	if app.Static {
		return
	}
	// What this deploy found, for `bay doctor` and `bay status`: Lore answers
	// its hash only inside a deploy command, so it is recorded, not asked.
	result := state.LoreSecretUnknown
	defer func() {
		if err := a.s.store.RecordLoreSecret(app.Key(), result, time.Now()); err != nil {
			a.s.log.Error("could not record the Lore APP_SECRET comparison", "app", app.Key(), "err", err)
		}
	}()
	if !lore.supported {
		return
	}
	if current, ok := a.s.store.Get(app.Key()); ok && current.RestorePending != nil {
		a.s.log.Info("APP_SECRET not escrowed to Lore while a restore is pending", "app", app.Key(), "command", cmd.ID)
		return
	}
	key, err := deploy.ReadAppSecret(a.s.instanceDir(app))
	if err != nil || key == "" {
		a.s.log.Warn("could not read the instance's APP_SECRET to escrow it to Lore", "app", app.Key(), "err", err)
		return
	}
	if connector.SHA256Hex(key) == lore.sha256 {
		result = state.LoreSecretMatch
		return
	}
	ans, supported, err := connector.PushAppSecret(ctx, client, cfg, cmd.ID, key)
	switch {
	case err != nil:
		a.s.log.Warn("could not escrow the instance's APP_SECRET to Lore; the next deploy tries again", "app", app.Key(), "command", cmd.ID, "err", err)
	case !supported:
		a.s.log.Info("Lore has no APP_SECRET escrow for this command (an older Lore)", "app", app.Key(), "command", cmd.ID)
	case ans.Replaced:
		result = state.LoreSecretSent
		a.s.log.Warn("Lore held another APP_SECRET for this copy and now holds the one this instance runs on", "app", app.Key(), "command", cmd.ID)
	case ans.Stored:
		result = state.LoreSecretSent
		a.s.log.Info("APP_SECRET escrowed to Lore", "app", app.Key(), "command", cmd.ID)
	default:
		result = state.LoreSecretMatch
	}
}

// loreSecret is what a deploy learned of Lore's APP_SECRET for its copy:
// whether Lore has the route, and the hash of what it holds ("" for none),
// for the escrow that follows the deploy.
type loreSecret struct {
	supported bool
	sha256    string
}

// keepArtifacts bounds the local cache under <root>/artifacts: enough for a
// rollback to the last few releases to cost no download, small enough that
// the cache never becomes the thing filling the disk.
const keepArtifacts = 5

/*
writeSecretsFile stages the pulled set the way the deploying user stages
`--secrets-file`: a 0600 regular file under the Bay root, which
`deploy.ConsumeSecretsFile` reads, validates and unlinks, and which the caller
removes if that refused it unread. Nothing else ever holds the values: not this
function's error, not a log.

Values are written literally, one per line, which is what ParseAssignments
reads; a value with a line break cannot be carried that way and is refused by
name rather than mangled.
*/
func (a *actions) writeSecretsFile(secrets map[string]string) (string, error) {
	if len(secrets) == 0 {
		return "", nil
	}
	keys := make([]string, 0, len(secrets))
	for k := range secrets {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var b strings.Builder
	for _, k := range keys {
		v := secrets[k]
		if strings.ContainsAny(v, "\r\n") {
			return "", fmt.Errorf("secret %s holds a line break, which the instance env cannot carry", k)
		}
		b.WriteString(k)
		b.WriteString("=")
		b.WriteString(v)
		b.WriteString("\n")
	}
	// CreateTemp creates the file 0600, which is the mode ConsumeSecretsFile
	// requires and the only one a secrets file may have.
	f, err := os.CreateTemp(a.s.root, ".deploy-secrets-*")
	if err != nil {
		return "", err
	}
	if _, err := f.WriteString(b.String()); err != nil {
		f.Close()
		os.Remove(f.Name())
		return "", err
	}
	if err := f.Close(); err != nil {
		os.Remove(f.Name())
		return "", err
	}
	return f.Name(), nil
}

// artifactSuffixes are the names a cached artifact may carry, newest first.
//
// ⚠️ **Both, and `.tar.gz` is not going away.** New artifacts are zstd, but a
// host holds whatever it pulled before the change. A prune that matched only
// one suffix would stop seeing the others entirely: they would never be
// counted, never be trimmed, and leak disk on the longest-running hosts —
// exactly the ones with the most of them.
var artifactSuffixes = []string{".tar.zst", ".tar.gz"}

// isArtifactName reports whether a cache-directory entry is an artifact.
func isArtifactName(name string) bool {
	for _, suffix := range artifactSuffixes {
		if strings.HasSuffix(name, suffix) {
			return true
		}
	}
	return false
}

// cachedArtifact finds an artifact already held for this digest, under any of
// the names one may carry.
func cachedArtifact(dir, sha256 string) (string, bool) {
	for _, suffix := range artifactSuffixes {
		path := filepath.Join(dir, sha256+suffix)
		if connector.ArtifactCached(path, sha256) {
			return path, true
		}
	}
	return "", false
}

// pruneArtifacts keeps the newest `keep` cached artifacts and removes the
// rest. Never fatal: a cache that could not be trimmed is disk used, not a
// deploy that failed.
func (a *actions) pruneArtifacts(dir string, keep int) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	type cached struct {
		name string
		mod  time.Time
	}
	var files []cached
	for _, e := range entries {
		if e.IsDir() || !isArtifactName(e.Name()) {
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		files = append(files, cached{e.Name(), info.ModTime()})
	}
	sort.Slice(files, func(i, j int) bool { return files[i].mod.After(files[j].mod) })
	for _, f := range files[min(keep, len(files)):] {
		_ = os.Remove(filepath.Join(dir, f.name))
	}
}

/*
stackDeploy applies a stack revision for Lore: the bundle is pulled by digest
through the same verified fetch as a deploy's artifact, the command's secret
set becomes the environment's variables, and the stack deploy validates
everything else. Refused, like a deploy, while the host does not accept
deploys.
*/
func (a *actions) stackDeploy(ctx context.Context, cmd connector.Command, send func(connector.Ack) error) (status, step, reason string) {
	if !a.latestWelcome().DeployAllowed {
		return "failed", "", "this host does not accept deploys: its owner has not allowed them, and the welcome frame said so"
	}
	if _, _, err := stackKeyOf(cmd.Stack + "/" + cmd.Environment); err != nil {
		return "failed", "", err.Error()
	}
	opts := stackDeployOptions{Stack: cmd.Stack, Env: cmd.Environment, Revision: cmd.Revision}
	if cmd.Revision == 0 {
		if cmd.Artifact == nil || len(cmd.Artifact.SHA256) != 64 {
			return "failed", "", "a stack-deploy needs a bundle (by digest) or a revision to roll back to"
		}
		cfg, ok, err := connector.NewStore(a.s.root).Load()
		if err != nil || !ok {
			return "failed", "", "no connector is configured on this bay, so there is nothing to pull from"
		}
		client := &http.Client{Timeout: connector.FetchTimeout}
		want := strings.ToLower(cmd.Artifact.SHA256)
		dest := filepath.Join(a.s.root, "artifacts", want+".bundle")
		if !connector.ArtifactCached(dest, want) {
			step = "downloading"
			_ = send(connector.NewAck(cmd.ID, "running", step, ""))
			if err := connector.PullArtifact(ctx, client, cfg, cmd.ID, want, dest, func() {
				step = "verifying"
				_ = send(connector.NewAck(cmd.ID, "running", step, ""))
			}); err != nil {
				return "failed", step, err.Error()
			}
		}
		secrets, err := connector.PullSecrets(ctx, client, cfg, cmd.ID)
		if err != nil {
			return "failed", "deploying", "could not pull the secret set: " + err.Error()
		}
		if len(secrets) > 0 {
			if _, err := stack.SetVars(a.s.root, cmd.Stack, cmd.Environment, secrets); err != nil {
				return "failed", "deploying", err.Error()
			}
		}
		registries, pulled, err := connector.PullRegistries(ctx, client, cfg, cmd.ID)
		if err != nil {
			return "failed", "deploying", "could not pull the registry credentials: " + err.Error()
		}
		if pulled {
			if err := a.s.replaceStackRegistries(cmd.Stack, cmd.Environment, registries); err != nil {
				return "failed", "deploying", err.Error()
			}
		}
		opts.Bundle = dest
	}
	if err := a.s.applyStackSettings(cmd.Stack, cmd.Environment, cmd.BaseDomain, cmd.Routes); err != nil {
		return "failed", "deploying", err.Error()
	}
	_ = send(connector.NewAck(cmd.ID, "running", "deploying", ""))
	out, err := a.s.deployStack(ctx, opts)
	if err != nil {
		return "failed", "deploying", err.Error()
	}
	// What the deploy did, for Lore's deployment row: before the terminal ack,
	// which closes the upload. A refusal (an older Lore) is logged, never a
	// failed deploy: the stack is running.
	if cfg, ok, _ := connector.NewStore(a.s.root).Load(); ok {
		if body, err := json.Marshal(out); err == nil {
			client := &http.Client{Timeout: connector.FetchTimeout}
			if err := connector.PushOutcome(ctx, client, cfg, cmd.ID, body); err != nil {
				a.s.log.Warn("the stack deploy's outcome did not reach lore", "command", cmd.ID, "err", err)
			}
		}
	}
	a.s.log.Info("lore stack deploy served", "command", cmd.ID, "stack", cmd.Stack+"/"+cmd.Environment, "revision", out.Revision)
	return "done", "", ""
}

// hostPattern is a bare host name: dot-separated labels of letters, digits
// and inner hyphens, with at least one dot. No scheme, port, path or
// wildcard, since each entry becomes a route and a certificate.
var hostPattern = regexp.MustCompile(`^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$`)

/*
normalizeDomains checks the domains a connector deploy carries, the way
`--domain` takes them: each trimmed and lowercased, duplicates dropped with
the first kept (it is the canonical one), and the whole list refused when one
entry is not a bare host or when nothing is left. Present means "replace",
so an empty list would leave the copy answering nowhere.
*/
func normalizeDomains(raw []string) ([]string, error) {
	out := make([]string, 0, len(raw))
	seen := map[string]bool{}
	for _, entry := range raw {
		host := strings.ToLower(strings.TrimSpace(entry))
		host = strings.TrimSuffix(host, ".")
		if len(host) > 253 || !hostPattern.MatchString(host) {
			return nil, fmt.Errorf("domain %q is not a bare host name (no scheme, port, path or wildcard)", entry)
		}
		if seen[host] {
			continue
		}
		seen[host] = true
		out = append(out, host)
	}
	if len(out) == 0 {
		return nil, errors.New("domains is present but empty: send at least one host, or leave it out to keep the copy's domains")
	}
	return out, nil
}
