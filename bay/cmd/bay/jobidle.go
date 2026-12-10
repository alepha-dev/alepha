package main

import (
	"context"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
	"time"
)

/*
The idle guard (#Q4718): an agent job that writes nothing is poked, then
killed.

A job's deadline is hours long, and an agent can stop well before it: one
waiting on a background task's notification that never comes, one blocked
on a tool that hangs. Without a guard it sits silent until its deadline,
holding a lane and a workspace.

The guard watches the agent's stdout and stderr (Bay's own lines do not
count). After `idleSeconds` with no byte on either, it writes one message to
the agent, the same path as a member's `job-message`: a live agent reads it
and answers, which is output, and the clock starts again. If nothing follows
within the further window (as long again, 10 min at most), the process group
is killed and the job acks `timed_out`, "no output for N min".

One poke per job. An agent that answers it and then goes silent again (it
ended its turn and waits on the same dead task) is not poked a second time:
the next silence of the window and the further one kills it. A guard that
poked every silence would keep such a job alive, a turn spent at each poke,
until its deadline.

How a long tool call is told apart from a hang: by the default window and by
the poke, not by parsing the stream. The default (20 min) is twice the
longest foreground tool call Claude Code allows (its Bash tool stops at
10 min), and while a foreground tool runs the CLI still reads the poke once
it returns, well inside the further window. A background task the agent
waits on is no output either: the poke wakes the agent, which checks the
task and says so. Only an agent that answers nothing at all is killed. A
prompt that runs something longer and quieter on purpose raises its idle
window.

A job whose agent takes no message (a turn whose input is already closed)
cannot be poked: the log says so, and the kill follows the same further
window. A JSON run (a chat agent's turn) has no guard: it prints its one
result at its end and nothing before, so its silence says nothing; its
timeout bounds it.
*/

const (
	// defaultJobIdleSeconds is the idle window of a spec that names none.
	defaultJobIdleSeconds = 20 * 60
	// defaultChatIdleSeconds is how long a persistent chat session waits
	// between turns before closing stdin cleanly (#Q4892).
	defaultChatIdleSeconds = 3 * 60
	// minJobIdleSeconds bounds a spec's window from below: under a minute
	// is a model thinking, not a hang.
	minJobIdleSeconds = 60
	// maxIdlePokeWindowSeconds is the most the guard waits after its poke;
	// a shorter idle window waits as long as itself.
	maxIdlePokeWindowSeconds = 10 * 60
)

// idleSeconds is the job's idle window, the default when its spec names none.
func (s jobSpec) idleSeconds() int {
	if s.IdleSeconds > 0 {
		return s.IdleSeconds
	}
	return defaultJobIdleSeconds
}

// idlePokeMessage is what the poke says to the agent.
func idlePokeMessage(idleSeconds int) string {
	return fmt.Sprintf("Bay: this job has written nothing for %s. If you are waiting on a background task, check whether it is still running: its notification may never come. Then carry on, or end your turn.", spanOf(idleSeconds))
}

/*
The finishing grace (#Q4918): once a job's input closed on its agent's last
turn (a result, no background task left), the CLI has nothing left to do and
should exit. One that does not, held by something it started, is stopped
after finishGraceSeconds, and the job ends as its last result says: done on
a reply, failed on an error. Without the grace it sat silent until the idle
guard killed it as timed_out, half an hour later, although it had finished.
*/
const finishGraceSeconds = 60

// finishedError is the cause of a job stopped after its last turn because
// its CLI did not exit within the grace.
type finishedError struct{}

func (finishedError) Error() string {
	return fmt.Sprintf("the agent's CLI did not exit within %s of its last turn; Bay stopped its process group", spanOf(finishGraceSeconds))
}

// idleError is the cause of a job the guard killed.
type idleError struct {
	idleSeconds   int
	windowSeconds int
	poked         bool
	pokeError     string
	// again is a silence after an earlier poke the agent answered: no
	// second poke was sent.
	again bool
}

func (e idleError) Error() string {
	if e.again {
		return fmt.Sprintf("no output for %s again after the agent answered Bay's poke, and none in the %s after; the process group was killed", spanOf(e.idleSeconds), spanOf(e.windowSeconds))
	}
	if e.poked {
		return fmt.Sprintf("no output for %s, and none in the %s after Bay poked the agent; the process group was killed", spanOf(e.idleSeconds), spanOf(e.windowSeconds))
	}
	return fmt.Sprintf("no output for %s, and Bay could not poke the agent (%s); killed %s later with still none; the process group was killed", spanOf(e.idleSeconds), e.pokeError, spanOf(e.windowSeconds))
}

// spanOf says a number of seconds the way a person reads it: `20 min`,
// `90 s`.
func spanOf(seconds int) string {
	if seconds >= 60 && seconds%60 == 0 {
		return fmt.Sprintf("%d min", seconds/60)
	}
	return fmt.Sprintf("%d s", seconds)
}

type idleGuard struct {
	idleSeconds   int
	windowSeconds int
	log           *jobLog
	poke          func(string) error
	// last is when the agent last wrote, in UnixNano.
	last atomic.Int64
	// paused is true between turns of a persistent chat session (#Q4892):
	// waiting for the next user message is not a hang.
	paused atomic.Bool
	// turnSeq increments when a new turn begins, resetting poke state.
	turnSeq atomic.Uint64
}

// pause suspends the hang guard while a persistent chat session waits between
// turns (#Q4892).
func (g *idleGuard) pause() {
	g.paused.Store(true)
}

// resume restarts the hang guard for a newly started turn (#Q4892).
func (g *idleGuard) resume() {
	g.last.Store(time.Now().UnixNano())
	g.turnSeq.Add(1)
	g.paused.Store(false)
}

func newIdleGuard(idleSeconds int, log *jobLog, poke func(string) error) *idleGuard {
	g := &idleGuard{idleSeconds: idleSeconds, windowSeconds: min(idleSeconds, maxIdlePokeWindowSeconds), log: log, poke: poke}
	g.last.Store(time.Now().UnixNano())
	return g
}

// watch wraps one of the agent's streams so each write resets the clock.
func (g *idleGuard) watch(w io.Writer) io.Writer { return idleWriter{w: w, g: g} }

type idleWriter struct {
	w io.Writer
	g *idleGuard
}

func (w idleWriter) Write(p []byte) (int, error) {
	if len(p) > 0 {
		w.g.last.Store(time.Now().UnixNano())
	}
	return w.w.Write(p)
}

// run watches until ctx ends, and stops it with an idleError when the agent
// stayed silent through the window and the poke's.
func (g *idleGuard) run(ctx context.Context, stop context.CancelCauseFunc) {
	idle := time.Duration(g.idleSeconds) * jobSecond
	window := time.Duration(g.windowSeconds) * jobSecond
	tick := max(min(idle/20, 30*time.Second), 10*time.Millisecond)
	ticker := time.NewTicker(tick)
	defer ticker.Stop()
	// pokedAt is the clock reading of the silence the poke answered, zero
	// while none is pending; poked says the job had its one poke.
	var pokedAt int64
	var poked bool
	var pokeErr string
	var pokeMu sync.Mutex
	seenTurn := g.turnSeq.Load()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
		if g.paused.Load() {
			continue
		}
		if cur := g.turnSeq.Load(); cur != seenTurn {
			seenTurn = cur
			pokedAt = 0
			poked = false
			pokeMu.Lock()
			pokeErr = ""
			pokeMu.Unlock()
		}
		last := g.last.Load()
		if pokedAt != 0 && last != pokedAt {
			// The agent wrote since the poke: a new silence starts over.
			pokedAt = 0
		}
		silent := time.Since(time.Unix(0, last))
		if pokedAt == 0 && poked {
			// A silence after the one poke: no second, the kill follows the
			// window and the further one.
			if silent < idle+window {
				continue
			}
			stop(idleError{idleSeconds: g.idleSeconds, windowSeconds: g.windowSeconds, poked: true, again: true})
			return
		}
		if pokedAt == 0 {
			if silent < idle {
				continue
			}
			pokedAt, poked = last, true
			g.log.Note(fmt.Sprintf("no output from the agent for %s: poking it", spanOf(g.idleSeconds)))
			// In the background: a write to an agent that reads nothing must
			// never hold the guard back from its kill.
			go func() {
				if err := g.poke(idlePokeMessage(g.idleSeconds)); err != nil {
					pokeMu.Lock()
					pokeErr = err.Error()
					pokeMu.Unlock()
					g.log.Note("could not poke the agent: " + err.Error())
				}
			}()
			continue
		}
		if silent < idle+window {
			continue
		}
		pokeMu.Lock()
		why := idleError{idleSeconds: g.idleSeconds, windowSeconds: g.windowSeconds, poked: pokeErr == "", pokeError: pokeErr}
		pokeMu.Unlock()
		stop(why)
		return
	}
}
