package main

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

// wireRecorder keeps every frame a connection would carry, acks and logs.
type wireRecorder struct {
	mu   sync.Mutex
	acks []connector.Ack
	logs []connector.LogFrame
}

func (r *wireRecorder) send(frame any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	switch f := frame.(type) {
	case connector.Ack:
		r.acks = append(r.acks, f)
	case connector.LogFrame:
		r.logs = append(r.logs, f)
	}
	return nil
}

func (r *wireRecorder) ackFor(id string) (connector.Ack, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	for i := len(r.acks) - 1; i >= 0; i-- {
		if r.acks[i].ID == id {
			return r.acks[i], true
		}
	}
	return connector.Ack{}, false
}

func (r *wireRecorder) logText(id string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var b strings.Builder
	for _, f := range r.logs {
		if f.ID == id {
			b.WriteString(f.Data)
		}
	}
	return b.String()
}

// TestARestartDuringAJobEndsItInLore is #Q4915: a Bay that stops mid-job
// leaves its spool behind, and the next one reports that job failed on its
// first welcome, log tail first, instead of leaving it running in Lore.
func TestARestartDuringAJobEndsItInLore(t *testing.T) {
	f := newDeployFixture(t)
	// What the dead process left: a spool, no outcome.
	spool := jobLogDir(f.root, "job-killed")
	if err := os.MkdirAll(spool, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(spool, "stdout.log"), []byte("the agent was working\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	// And a job that ended with its log not all sent: its redelivery replays
	// it, so it is not lost.
	ended := jobLogDir(f.root, "job-ended")
	if err := os.MkdirAll(ended, 0o700); err != nil {
		t.Fatal(err)
	}
	prior, err := connector.OpenOutcomes(f.root)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := prior.Finish("job-ended", "done", "", "", connector.Extra{Job: true}, time.Now()); err != nil {
		t.Fatal(err)
	}

	acts := newActions(f.server)
	if len(acts.lost) != 1 || acts.lost[0] != "job-killed" {
		t.Fatalf("lost = %v, want [job-killed]", acts.lost)
	}
	if out, _ := acts.outcomes.Get("job-ended"); out.Status != "done" {
		t.Fatalf("an ended job's outcome became %+v", out)
	}

	wire := &wireRecorder{}
	acts.sendFrame = wire.send
	acts.generation = func() uint64 { return 1 }
	acts.Welcome(connector.Welcome{JobsAllowed: true})
	waitFor(t, func() bool { _, ok := wire.ackFor("job-killed"); return ok })

	ack, _ := wire.ackFor("job-killed")
	if ack.Status != "failed" || !strings.Contains(ack.Reason, "bay restarted while this job ran") {
		t.Fatalf("ack = %+v", ack)
	}
	if _, ok := wire.ackFor("job-ended"); ok {
		t.Fatal("an ended job was acked unasked")
	}
	if log := wire.logText("job-killed"); !strings.Contains(log, "the agent was working") || !strings.Contains(log, "bay restarted") {
		t.Fatalf("the killed job's log tail = %q", log)
	}
	// All of it sent: the spool is gone, and the next start finds nothing.
	waitFor(t, func() bool { _, err := os.Stat(spool); return os.IsNotExist(err) })
	if again := newActions(f.server); len(again.lost) != 0 {
		t.Fatalf("a second start found %v lost", again.lost)
	}

	// A redelivered job-run of it re-acks the failure and runs nothing.
	rec := &ackRecorder{}
	acts.Command(context.Background(), connector.Command{ID: "job-killed", Kind: "job-run"}, rec.send)
	if last := rec.last(); last.Status != "failed" || !strings.Contains(last.Reason, "bay restarted") {
		t.Fatalf("redelivery ack = %+v", last)
	}
}

// TestCancellingAJobThisBayDoesNotRunEndsIt is #Q4915's second half: a
// job-cancel for a job this bay forgot used to answer "no such job" and leave
// the job running in Lore.
func TestCancellingAJobThisBayDoesNotRunEndsIt(t *testing.T) {
	t.Run("an unknown job is reported cancelled, and a late job-run of it never starts", func(t *testing.T) {
		w := newJobWorld(t)
		rec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "cancel-1", Kind: "job-cancel", JobCommandID: "job-gone"}, rec.send)
		var job, cancel connector.Ack
		for _, a := range rec.acks {
			switch a.ID {
			case "job-gone":
				job = a
			case "cancel-1":
				cancel = a
			}
		}
		if job.Status != connector.AckCancelled {
			t.Fatalf("the job's ack = %+v", job)
		}
		if cancel.Status != "done" || !strings.Contains(cancel.Reason, "reported cancelled") {
			t.Fatalf("the cancel's ack = %+v", cancel)
		}
		late := w.run("job-gone", w.agentSpec(nil))
		if last := late.last(); last.Status != connector.AckCancelled {
			t.Fatalf("a late job-run = %+v", last)
		}
		if ids := w.acts.jobs.runningIDs(); ids != "" {
			t.Fatalf("the cancelled job runs: %q", ids)
		}
	})

	t.Run("a job that ended has its stored ack said again", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\necho '{\"type\":\"result\",\"is_error\":false,\"result\":\"OK\"}'\n")
		if last := w.run("job-done", w.agentSpec(nil)).last(); last.Status != "done" {
			t.Fatalf("run ack = %+v", last)
		}
		rec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "cancel-2", Kind: "job-cancel", JobCommandID: "job-done"}, rec.send)
		if len(rec.acks) < 2 || rec.acks[1].ID != "job-done" || rec.acks[1].Status != "done" || rec.acks[1].Result != "OK" {
			t.Fatalf("acks = %+v", rec.acks)
		}
		if last := rec.last(); last.ID != "cancel-2" || !strings.Contains(last.Reason, "already ended (done)") {
			t.Fatalf("the cancel's ack = %+v", last)
		}
	})
}
