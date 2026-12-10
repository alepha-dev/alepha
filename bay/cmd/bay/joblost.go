package main

import (
	"context"
	"os"
	"path/filepath"
	"sort"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
Jobs a restart killed (#Q4915).

A `job-run` is `running` in memory only (connector.Outcomes), and Lore re-sends
on reconnect only the commands it never heard about, never a `running` one. So
a Bay that dies mid-job (a `systemctl restart`, a crash, a reboot) took the
agent with it, and nothing ever told Lore: the job read `running` until Lore's
sweep timed it out, hours later, and a `job-cancel` meanwhile answered "no such
job runs on this bay" and changed nothing.

What tells them apart at start is the log spool (joblog.go): a job opens it
before its agent starts and removes it once its last bytes reached Lore. A
handoff never starts while a job runs (handoff.go), so a spool with no stored
outcome, found when this process starts, is a job no process runs any more.
Each one is recorded as failed, its spool kept, and reported on every welcome
of this process: its log tail first, then the ack that ends it. An ack for a
command Lore already ended is ignored there, so saying it again is harmless.
*/

// lostJobReason is what a job a restart killed ends with, in Lore and in its log.
const lostJobReason = "bay restarted while this job ran, and its agent did not survive it; the job's branch and workspace are kept as the agent left them"

// recordLostJobs records every job spool with no outcome as failed, and
// returns their ids, oldest first.
func (a *actions) recordLostJobs() []string {
	entries, err := os.ReadDir(filepath.Join(a.s.root, "jobs"))
	if err != nil {
		return nil
	}
	type spool struct {
		id string
		at time.Time
	}
	var found []spool
	for _, e := range entries {
		if !e.IsDir() {
			continue
		}
		id := e.Name()
		if _, ok := a.outcomes.Get(id); ok {
			// Ended, its log not all sent: its redelivery replays it.
			continue
		}
		info, err := e.Info()
		if err != nil {
			continue
		}
		found = append(found, spool{id, info.ModTime()})
	}
	sort.Slice(found, func(i, j int) bool { return found[i].at.Before(found[j].at) })
	ids := make([]string, 0, len(found))
	for _, f := range found {
		if log, err := openJobLog(a.s.root, f.id); err == nil {
			log.Note(lostJobReason)
		}
		if _, err := a.outcomes.Finish(f.id, "failed", "", lostJobReason, connector.Extra{Job: true}, time.Now()); err != nil {
			a.s.log.Warn("could not record a job the restart killed", "command", f.id, "err", err)
			continue
		}
		a.s.log.Warn("a job ran when bay last stopped; reported to Lore as failed", "command", f.id)
		ids = append(ids, f.id)
	}
	return ids
}

// reportLostJobs sends each lost job's log tail, then its stored ack. Run on
// every welcome: a connection that drops before the ack lands gets it on the
// next one.
func (a *actions) reportLostJobs(ctx context.Context) {
	if a.sendFrame == nil {
		return
	}
	for _, id := range a.lost {
		out, ok := a.outcomes.Get(id)
		if !ok {
			continue
		}
		a.replayJobLog(ctx, id)
		if err := a.sendFrame(outcomeAck(out)); err != nil {
			return
		}
	}
}

// outcomeAck is the ack that says a stored outcome again.
func outcomeAck(out connector.Outcome) connector.Ack {
	ack := connector.NewAck(out.ID, out.Status, out.Step, out.Reason)
	ack.ExitCode = out.ExitCode
	ack.Commit = out.Commit
	ack.Result, ack.ResultTruncated = out.Result, out.ResultTruncated
	ack.Totals = out.Totals
	ack.URL = out.URL
	ack.AppSecretSource = out.AppSecretSource
	ack.Warning = connector.CutWarning(out.Warning)
	return ack
}
