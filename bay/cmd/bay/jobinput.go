package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"time"
)

/*
A running agent job's stdin (#Q4456): what lets a member poke a job.

An adapter with Messages runs its CLI reading user messages as stream-json
lines on stdin: the prompt is the first line, and the stdin stays open so a
`job-message` can write another while the job runs. Claude Code reads one
between two tool calls, or starts a new turn with it when it sits idle
waiting on a background task.

A job nobody pokes must still end as it does with `-p <prompt>`: the stdin
is closed once a `result` line arrived and the last `background_tasks_changed`
listed no task (or none was ever listed). With a task still running, the CLI
waits for it, takes its last turn on its notification, and that turn's
result closes it. Once closed, a message is refused: the job is finishing.
*/
type jobInput struct {
	// mu guards the pipe and whether it is closed; wmu orders the writes on
	// it, the prompt first. A write is never made under mu, so closing the
	// input never waits on an agent that is not reading.
	mu     sync.Mutex
	w      io.WriteCloser
	closed bool
	wmu    sync.Mutex
	// acp is the protocol client of an agent driven over ACP (#Q4647): a
	// message is one more prompt, and the client closes the input.
	acp *acpClient
	// onSend runs under mu when a stream-json message is accepted on stdin,
	// cancelling a persistent chat session's between-turn idle timer (#Q4892).
	onSend func()
}

var (
	errJobInputNone   = errors.New("this job takes no messages: its agent CLI reads none while it runs")
	errJobInputClosed = errors.New("the job is finishing: its agent has ended its last turn and reads no more messages")
)

// userLine is a stream-json user message, one line.
func userLine(text string) []byte {
	raw, _ := json.Marshal(map[string]any{
		"type":    "user",
		"message": map[string]any{"role": "user", "content": text},
	})
	return append(raw, '\n')
}

/*
open hands the input its pipe, at once, and writes the prompt as the first
message in the background: a prompt past the pipe's buffer waits on the
agent reading it. A message sent meanwhile waits for the prompt, never goes
before it.
*/
func (in *jobInput) open(w io.WriteCloser, prompt string) {
	in.mu.Lock()
	in.w = w
	in.mu.Unlock()
	in.wmu.Lock()
	go func() {
		defer in.wmu.Unlock()
		_, _ = w.Write(userLine(prompt))
	}()
}

// openACP hands the input an ACP run's client (#Q4647).
func (in *jobInput) openACP(c *acpClient) {
	in.mu.Lock()
	defer in.mu.Unlock()
	in.acp = c
}

// setOnSend registers a hook run atomically under mu before a stream-json
// message is written (#Q4892).
func (in *jobInput) setOnSend(fn func()) {
	in.mu.Lock()
	defer in.mu.Unlock()
	in.onSend = fn
}

// send writes one user message to the running agent.
func (in *jobInput) send(text string) error {
	if in == nil {
		return errJobInputNone
	}
	in.mu.Lock()
	w, closed, acp, onSend := in.w, in.closed, in.acp, in.onSend
	if acp != nil {
		in.mu.Unlock()
		if closed {
			return errJobInputClosed
		}
		return acp.poke(text)
	}
	if w == nil {
		in.mu.Unlock()
		return errJobInputNone
	}
	if closed {
		in.mu.Unlock()
		return errJobInputClosed
	}
	if onSend != nil {
		onSend()
	}
	in.mu.Unlock()
	in.wmu.Lock()
	defer in.wmu.Unlock()
	if _, err := w.Write(userLine(text)); err != nil {
		return errJobInputClosed
	}
	return nil
}

// closeIf closes the agent's input only when shouldClose returns true while
// holding in.mu, so an idle close and an arriving message never race (#Q4892).
func (in *jobInput) closeIf(shouldClose func() bool) bool {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.closed || !shouldClose() {
		return false
	}
	if in.acp != nil {
		in.acp.close()
	}
	if in.w != nil {
		_ = in.w.Close()
	}
	in.closed = true
	return true
}

// close ends the agent's input, once. A write blocked on it fails.
func (in *jobInput) close() {
	in.mu.Lock()
	defer in.mu.Unlock()
	if in.acp != nil {
		in.acp.close()
	}
	if in.w != nil && !in.closed {
		_ = in.w.Close()
	}
	in.closed = true
}

/*
inputCloser reads the agent's stdout lines, untouched, and closes its input
when a turn ended with no background task left. Lines past maxResultLine are
skipped: a result or a task list is never that long.
*/
type inputCloser struct {
	mu      sync.Mutex
	in      *jobInput
	partial []byte
	skip    bool
	// tasks is how many background tasks the last list held.
	tasks int
	// idle is a turn ended (a result) with no user line read since: a task
	// list going empty then closes the input, as no turn may follow.
	idle bool
	// keepOpen keeps stdin open between turns in the chat lane (#Q4892),
	// delegating clean close to the between-turn idle timer instead.
	keepOpen    bool
	onTurnEnd   func()
	onTurnStart func()
	// onFinish runs once the input closes on the agent's last turn: the
	// job is finishing, and its CLI should exit (#Q4918).
	onFinish func()
}

// finish closes the input on the last turn and says the job is finishing.
func (c *inputCloser) finish() {
	c.in.close()
	if c.onFinish != nil {
		c.onFinish()
	}
}

/*
chatTurnIdle tracks the between-turn idle window of a persistent stream-json
chat session (#Q4892): after a turn finishes, the hang guard pauses and a
timer closes stdin cleanly once the window passes with no new message.
*/
type chatTurnIdle struct {
	mu           sync.Mutex
	betweenTurns bool
	stopped      bool
	gen          uint64
	timer        *time.Timer
	wait         time.Duration
	in           *jobInput
	guard        *idleGuard
	log          *jobLog
}

func newChatTurnIdle(wait time.Duration, in *jobInput, guard *idleGuard, log *jobLog) *chatTurnIdle {
	return &chatTurnIdle{wait: wait, in: in, guard: guard, log: log}
}

func (c *chatTurnIdle) turnEnded() {
	c.mu.Lock()
	if c.stopped {
		c.mu.Unlock()
		return
	}
	c.betweenTurns = true
	c.gen++
	gen := c.gen
	if c.timer != nil {
		c.timer.Stop()
	}
	if c.guard != nil {
		c.guard.pause()
	}
	wait := c.wait
	secs := int(wait / jobSecond)
	if secs <= 0 {
		secs = defaultChatIdleSeconds
	}
	c.timer = time.AfterFunc(wait, func() {
		closed := c.in.closeIf(func() bool {
			c.mu.Lock()
			defer c.mu.Unlock()
			if !c.betweenTurns || c.stopped || c.gen != gen {
				return false
			}
			c.stopped = true
			c.timer = nil
			return true
		})
		if closed && c.log != nil {
			c.log.Note(fmt.Sprintf("chat session idle for %s: closing input", spanOf(secs)))
		}
	})
	c.mu.Unlock()
}

func (c *chatTurnIdle) turnStarted() {
	c.mu.Lock()
	wasBetween := c.betweenTurns
	c.betweenTurns = false
	c.gen++
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	if wasBetween && c.guard != nil {
		c.guard.resume()
	}
	c.mu.Unlock()
}

func (c *chatTurnIdle) stop() {
	c.mu.Lock()
	c.stopped = true
	c.gen++
	if c.timer != nil {
		c.timer.Stop()
		c.timer = nil
	}
	c.mu.Unlock()
}

func (c *inputCloser) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	rest := p
	for len(rest) > 0 {
		i := bytes.IndexByte(rest, '\n')
		if i < 0 {
			c.hold(rest)
			break
		}
		c.hold(rest[:i])
		if !c.skip {
			c.line(c.partial)
		}
		c.partial, c.skip = c.partial[:0], false
		rest = rest[i+1:]
	}
	return len(p), nil
}

func (c *inputCloser) hold(b []byte) {
	if c.skip {
		return
	}
	if len(c.partial)+len(b) > maxResultLine {
		c.partial, c.skip = c.partial[:0], true
		return
	}
	c.partial = append(c.partial, b...)
}

func (c *inputCloser) line(raw []byte) {
	var event struct {
		Type    string            `json:"type"`
		Subtype string            `json:"subtype"`
		Tasks   []json.RawMessage `json:"tasks"`
	}
	if json.Unmarshal(raw, &event) != nil {
		return
	}
	switch {
	case event.Type == "system" && event.Subtype == "background_tasks_changed":
		c.tasks = len(event.Tasks)
		if c.tasks == 0 && c.idle {
			if c.keepOpen {
				if c.onTurnEnd != nil {
					c.onTurnEnd()
				}
			} else {
				c.finish()
			}
		}
	case event.Type == "user":
		// A message read, or a tool's result: a turn is running.
		c.idle = false
		if c.keepOpen && c.onTurnStart != nil {
			c.onTurnStart()
		}
	case event.Type == "result":
		c.idle = true
		if c.tasks == 0 {
			if c.keepOpen {
				if c.onTurnEnd != nil {
					c.onTurnEnd()
				}
			} else {
				c.finish()
			}
		}
	}
}
