package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
An agent driven over the Agent Client Protocol (#Q4647): JSON-RPC 2.0, one
message per line, on the agent's stdin and stdout. GitHub Copilot CLI runs
this way (`copilot --acp`), which #Q4645 chose over `copilot -p`: its MCP
config does not expand `${LORE_JOB_KEY}`, so `-p` could only take the job key
on its command line, while ACP takes Lore's server, its key in a header, in
`session/new`.

Bay is the client:

 1. `initialize`, declaring no client capability (no `fs`, no `terminal`):
    the agent works in its directory with its own tools;
 2. `session/new` with the job's directory and Lore's MCP server, the key in
    its `Authorization` header, so the key is on no command line, in no file
    and in no environment;
 3. `session/prompt` with the prompt.

A run with a session (#Q4649) names it by Lore's id, which is not Copilot's:
Copilot picks its own in `session/new`. Bay records the pair under its root
(acpSessions) once `session/new` answers, and a run that resumes sends
`session/load` with Copilot's id instead of `session/new`, the same
directory and the same server: Copilot replays the conversation as
`session/update`s, then answers, and the prompt follows. A resume whose
session this bay never recorded starts a new one, saying so in the log.

A `job-message` (a poke, #Q4456) is one more `session/prompt` on the same
session. Copilot cancels the running turn for it (the first prompt answers
`stopReason: cancelled`, the running tool call is dropped) and works on with
the whole conversation: a poke interrupts the running tool call, where
Claude's waits for it to end.

The agent's own requests are answered at once, nobody waiting on a person: a
`session/request_permission` with its allow option, anything else with a
JSON-RPC error (the client declared no capability for it).

The run ends when every prompt sent has its response and none is waiting to
be sent: Bay closes the agent's stdin, and the agent exits. The log is the
JSON-RPC stream as it passed, both ways, the key never in it: Bay's own lines
are logged as sent, `session/new`'s header values replaced.
*/
type acpClient struct {
	mu sync.Mutex
	// out is the queue of lines the writer sends to the agent's stdin, in
	// order; closed once, which closes the stdin.
	out    chan []byte
	closed bool
	// log is where every line, both ways, is written: the job's stdout,
	// Bay's own lines between two of the agent's.
	log *lineMerger
	// lines splits the agent's stdout for the protocol; only the copy
	// goroutine writes it.
	lines lineSplitter

	cwd    string
	prompt string
	mcpURL string
	key    string
	// model is selected over ACP (`session/set_model`) when non-empty (#Q4877).
	model string
	// session is the run's session (#Q4649), nil for a run with none: its
	// agent id is recorded on `session/new`, or loaded on a resume.
	session *acpSession

	nextID int
	// calls is the method of each request Bay sent and that has no response
	// yet.
	calls map[int]string
	// sessionID is set once the session is ready for prompts (`session/new`
	// or `session/load`, plus `session/set_model` when model is set); pokes
	// arriving before are queued.
	sessionID string
	// pendingSessionID holds the session id while `session/set_model` is in
	// flight, keeping sessionID empty so pokes stay queued until it finishes.
	pendingSessionID string
	// loading is the agent's id `session/load` was sent for.
	loading string
	queued  []string
	// prompts is how many `session/prompt` have no response yet.
	prompts int
	// failed is a protocol step that failed (initialize, session/new,
	// session/load, session/set_model): the run ends on it.
	failed string
	// keepOpen keeps stdin open across turns in the chat lane (#Q4892)
	// until idleWait passes with no new prompt.
	keepOpen    bool
	idleWait    time.Duration
	idleGen     uint64
	idleTimer   *time.Timer
	onTurnEnd   func()
	onTurnStart func()
	logNote     func(string)
}

// acpQueue is how many lines Bay may queue for the agent: a handful of
// replies and pokes, never this many.
const acpQueue = 256

func newACPClient(log *lineMerger, cwd, prompt, mcpURL, key, model string) *acpClient {
	return &acpClient{out: make(chan []byte, acpQueue), log: log, cwd: cwd, prompt: prompt,
		mcpURL: mcpURL, key: key, model: model, calls: map[int]string{}}
}

/*
acpSession is a run's session on an ACP agent (#Q4649): Lore's id, whether
the run resumes it, and where the agent's own id for it is kept.
*/
type acpSession struct {
	// file holds the agent's session id for Lore's.
	file   string
	resume bool
}

// acpSessions is where a bay keeps each ACP session's agent id, by project
// and Lore's session id: Bay's own files, never the job's workspace.
func acpSessions(root, project, id string) string {
	if project == "" {
		project = "_"
	}
	return filepath.Join(root, "acp-sessions", project, id)
}

// agentID is the agent's id recorded for the session, empty when none is.
func (s *acpSession) agentID() string {
	raw, err := os.ReadFile(s.file)
	if err != nil {
		return ""
	}
	id := strings.TrimSpace(string(raw))
	if !acpSessionID.MatchString(id) {
		return ""
	}
	return id
}

// record keeps the agent's id for the session.
func (s *acpSession) record(id string) error {
	if err := os.MkdirAll(filepath.Dir(s.file), 0o700); err != nil {
		return err
	}
	return os.WriteFile(s.file, []byte(id+"\n"), 0o600)
}

// acpSessionID is what an agent's session id may be to be loaded again: a
// name, never a path.
var acpSessionID = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

/*
start hands the client the agent's stdin and sends `initialize`. The writer
runs on its own goroutine, so a reply or a poke never waits on an agent that
is not reading while the reader holds the lock.
*/
func (c *acpClient) start(w io.WriteCloser) {
	go func() {
		for line := range c.out {
			if _, err := w.Write(line); err != nil {
				break
			}
		}
		_ = w.Close()
		// What was queued past a failed write is dropped.
		for range c.out {
		}
	}()
	c.mu.Lock()
	defer c.mu.Unlock()
	c.call("initialize", map[string]any{
		"protocolVersion":    1,
		"clientCapabilities": map[string]any{},
		"clientInfo":         map[string]any{"name": "bay", "version": version},
	})
}

// call sends a request and remembers its method. Called with mu held.
func (c *acpClient) call(method string, params any) {
	c.nextID++
	c.calls[c.nextID] = method
	c.send(map[string]any{"jsonrpc": "2.0", "id": c.nextID, "method": method, "params": params}, nil)
}

// send queues one message for the agent and logs it, `logged` in its place
// when the message itself holds the key. Called with mu held.
func (c *acpClient) send(msg any, logged any) {
	if c.closed {
		return
	}
	raw := acpLine(msg)
	c.out <- raw
	if logged != nil {
		raw = acpLine(logged)
	}
	c.log.own(raw)
}

// acpLine is one JSON-RPC message as a line, its text left as written: a
// prompt's `<` and `&` read as such in the log.
func acpLine(msg any) []byte {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(msg)
	return b.Bytes()
}

// close ends the agent's input, once.
func (c *acpClient) close() {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.closeLocked()
}

func (c *acpClient) closeLocked() {
	c.idleGen++
	if c.idleTimer != nil {
		c.idleTimer.Stop()
		c.idleTimer = nil
	}
	if !c.closed {
		c.closed = true
		close(c.out)
	}
}

// armIdleLocked pauses the hang guard and starts the between-turn idle timer
// for a persistent chat session (#Q4892). Called with mu held.
func (c *acpClient) armIdleLocked() {
	if c.closed || c.prompts > 0 || len(c.queued) > 0 {
		return
	}
	if c.onTurnEnd != nil {
		c.onTurnEnd()
	}
	c.idleGen++
	gen := c.idleGen
	if c.idleTimer != nil {
		c.idleTimer.Stop()
	}
	wait := c.idleWait
	if wait <= 0 {
		wait = time.Duration(defaultChatIdleSeconds) * jobSecond
	}
	secs := int(wait / jobSecond)
	if secs <= 0 {
		secs = defaultChatIdleSeconds
	}
	c.idleTimer = time.AfterFunc(wait, func() {
		c.mu.Lock()
		if c.closed || c.prompts > 0 || len(c.queued) > 0 || c.idleGen != gen {
			c.mu.Unlock()
			return
		}
		c.closeLocked()
		note := c.logNote
		c.mu.Unlock()
		if note != nil {
			note(fmt.Sprintf("chat session idle for %s: closing input", spanOf(secs)))
		}
	})
}

// disarmIdleLocked cancels any between-turn idle timer and resumes the hang
// guard when transitioning out of between-turn idle (#Q4892). Called with mu held.
func (c *acpClient) disarmIdleLocked() {
	c.idleGen++
	if c.idleTimer == nil {
		return
	}
	c.idleTimer.Stop()
	c.idleTimer = nil
	if c.onTurnStart != nil {
		c.onTurnStart()
	}
}

// poke sends a member's message as one more prompt (#Q4456), or queues it
// until the session exists.
func (c *acpClient) poke(text string) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return errJobInputClosed
	}
	if c.keepOpen {
		c.disarmIdleLocked()
	}
	if c.sessionID == "" {
		c.queued = append(c.queued, text)
		return nil
	}
	c.sendPrompt(text)
	return nil
}

// sendPrompt sends one `session/prompt`. Called with mu held.
func (c *acpClient) sendPrompt(text string) {
	c.prompts++
	c.call("session/prompt", map[string]any{
		"sessionId": c.sessionID,
		"prompt":    []map[string]string{{"type": "text", "text": text}},
	})
}

// newSession sends `session/new`. Called with mu held.
func (c *acpClient) newSession() {
	c.openSession("session/new", map[string]any{})
}

// openSession sends `session/new` or `session/load`, the key in Lore's
// header, and logs it with the header's value left out. Called with mu held.
func (c *acpClient) openSession(method string, extra map[string]any) {
	server := func(auth string) []map[string]any {
		if c.mcpURL == "" {
			return []map[string]any{}
		}
		return []map[string]any{{
			"type": "http", "name": mcpServerName, "url": c.mcpURL,
			"headers": []map[string]string{{"name": "Authorization", "value": auth}},
		}}
	}
	c.nextID++
	c.calls[c.nextID] = method
	msg := func(auth string) map[string]any {
		params := map[string]any{"cwd": c.cwd, "mcpServers": server(auth)}
		for k, v := range extra {
			params[k] = v
		}
		return map[string]any{"jsonrpc": "2.0", "id": c.nextID, "method": method, "params": params}
	}
	c.send(msg("Bearer "+c.key), msg("Bearer <redacted>"))
}

// ready selects the model over ACP when requested, or opens the session for
// prompts right away. Called with mu held.
func (c *acpClient) ready(id string) {
	if c.model != "" {
		c.pendingSessionID = id
		c.call("session/set_model", map[string]any{
			"sessionId": id,
			"modelId":   c.model,
		})
		return
	}
	c.opened(id)
}

// opened sends the prompt, then what was queued, once the session exists.
// Called with mu held.
func (c *acpClient) opened(id string) {
	c.sessionID = id
	c.sendPrompt(c.prompt)
	for _, text := range c.queued {
		c.sendPrompt(text)
	}
	c.queued = nil
}

/*
loadSession sends `session/load` with the agent's id recorded for the run's
session, Lore's server and its key as in `session/new`, or fails the run
when none is recorded. Called with mu held.
*/
func (c *acpClient) loadSession() {
	id := c.session.agentID()
	if id == "" {
		// Gone since the run started (jobs.go checks it first).
		c.fail("this bay has no record of the session to resume")
		return
	}
	c.loading = id
	c.openSession("session/load", map[string]any{"sessionId": id})
}

// acpMessage is any JSON-RPC message the agent writes.
type acpMessage struct {
	ID     *json.RawMessage `json:"id"`
	Method string           `json:"method"`
	Params json.RawMessage  `json:"params"`
	Result json.RawMessage  `json:"result"`
	Error  *struct {
		Message string `json:"message"`
	} `json:"error"`
}

/*
Write reads the agent's stdout lines, untouched (the log and the result
reader have their own copy), and moves the protocol on: the responses to
Bay's requests, and the agent's requests to Bay. Lines past maxResultLine are
skipped: no response Bay waits for is that long.
*/
func (c *acpClient) Write(p []byte) (int, error) {
	c.lines.write(p, c.line)
	return len(p), nil
}

func (c *acpClient) line(raw []byte) {
	var m acpMessage
	if json.Unmarshal(raw, &m) != nil || m.ID == nil {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if m.Method != "" {
		c.answer(*m.ID, m.Method, m.Params)
		return
	}
	var id int
	if json.Unmarshal(*m.ID, &id) != nil {
		return
	}
	method, ok := c.calls[id]
	if !ok {
		return
	}
	delete(c.calls, id)
	switch method {
	case "initialize":
		if m.Error != nil {
			c.fail("the agent refused initialize: " + m.Error.Message)
			return
		}
		if c.session != nil && c.session.resume {
			c.loadSession()
			return
		}
		c.newSession()
	case "session/new":
		var res struct {
			SessionID string `json:"sessionId"`
		}
		if m.Error != nil || json.Unmarshal(m.Result, &res) != nil || res.SessionID == "" {
			why := "no session id"
			if m.Error != nil {
				why = m.Error.Message
			}
			c.fail("the agent refused session/new: " + why)
			return
		}
		if c.session != nil {
			if !acpSessionID.MatchString(res.SessionID) {
				c.fail("the agent answered a session id Bay cannot keep: " + res.SessionID)
				return
			}
			if err := c.session.record(res.SessionID); err != nil {
				c.fail("could not record the session: " + err.Error())
				return
			}
		}
		c.ready(res.SessionID)
	case "session/load":
		if m.Error != nil {
			c.fail("the agent could not load the session: " + m.Error.Message)
			return
		}
		c.ready(c.loading)
	case "session/set_model":
		if m.Error != nil {
			c.fail("the agent refused session/set_model: " + m.Error.Message)
			return
		}
		id := c.pendingSessionID
		c.pendingSessionID = ""
		c.opened(id)
	case "session/prompt":
		c.prompts--
		if c.prompts <= 0 {
			c.prompts = 0
			if c.keepOpen {
				c.armIdleLocked()
			} else {
				// Every prompt answered and none waiting: the run is over.
				c.closeLocked()
			}
		}
	}
}

// answer replies to the agent's own request: permission granted, anything
// else refused. Called with mu held.
func (c *acpClient) answer(id json.RawMessage, method string, params json.RawMessage) {
	if method == "session/request_permission" {
		var req struct {
			Options []struct {
				OptionID string `json:"optionId"`
				Kind     string `json:"kind"`
			} `json:"options"`
		}
		_ = json.Unmarshal(params, &req)
		chosen := ""
		for _, kind := range []string{"allow_once", "allow_always"} {
			for _, o := range req.Options {
				if chosen == "" && o.Kind == kind {
					chosen = o.OptionID
				}
			}
		}
		if chosen != "" {
			c.send(map[string]any{"jsonrpc": "2.0", "id": id,
				"result": map[string]any{"outcome": map[string]any{"outcome": "selected", "optionId": chosen}}}, nil)
			return
		}
	}
	c.send(map[string]any{"jsonrpc": "2.0", "id": id,
		"error": map[string]any{"code": -32601, "message": "bay answers no " + method + ": a job runs with no person to ask"}}, nil)
}

// fail ends the run on a protocol step the agent refused. Called with mu held.
func (c *acpClient) fail(why string) {
	if c.failed == "" {
		c.failed = why
	}
	c.closeLocked()
}

// failure is the protocol step that failed, if one did.
func (c *acpClient) failure() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.failed
}

/*
acpResult reads an ACP agent's stream (Copilot, Antigravity) for the run's
final reply and what it cost (#Q4288, #Q4293, #Q4877). The reply is the
agent's last message: the `agent_message_chunk` text since its last tool call.
A turn ends on a `session/prompt` response with its `stopReason` and, when
the model was called, its `usage`.

A turn the agent could not run (no quota, an unknown model) may be a JSON-RPC
error or one chunk `Error: <message>` ending `end_turn` with no usage. Both
become an error result; one that names the quota (HTTP 402 / RESOURCE_EXHAUSTED)
starts `quota_exceeded: `, which Lore shows as such on the job's page.
*/
type acpResult struct {
	// text is the message being written since the last tool call.
	text   strings.Builder
	reply  string
	errMsg string
	ok     bool
	totals connector.JobTotals
	usage  bool
}

type acpUsage struct {
	InputTokens       *int64 `json:"inputTokens"`
	OutputTokens      *int64 `json:"outputTokens"`
	CachedReadTokens  *int64 `json:"cachedReadTokens"`
	CachedWriteTokens *int64 `json:"cachedWriteTokens"`
	ThoughtTokens     *int64 `json:"thoughtTokens"`
	TotalTokens       *int64 `json:"totalTokens"`
}

// acpUsageTotals maps ACP usage fields into JobTotals, folding cached
// read/write tokens into InputTokens and thoughtTokens into OutputTokens only
// when totalTokens shows they are not already included (Antigravity separates
// cachedReadTokens from inputTokens while including thoughtTokens in
// outputTokens; Copilot includes both in inputTokens/outputTokens).
func acpUsageTotals(u *acpUsage) (connector.JobTotals, bool) {
	if u == nil {
		return connector.JobTotals{}, false
	}
	if u.InputTokens == nil && u.OutputTokens == nil && u.CachedReadTokens == nil && u.CachedWriteTokens == nil && u.ThoughtTokens == nil {
		return connector.JobTotals{}, false
	}
	val := func(p *int64) int64 {
		if p == nil {
			return 0
		}
		return *p
	}
	in := val(u.InputTokens)
	out := val(u.OutputTokens)
	cached := val(u.CachedReadTokens) + val(u.CachedWriteTokens)
	thought := val(u.ThoughtTokens)
	if u.TotalTokens != nil && *u.TotalTokens > 0 {
		total := *u.TotalTokens
		switch {
		case in+out == total:
			// Already included in inputTokens / outputTokens (Copilot).
		case cached > 0 && in+cached+out == total:
			// Cached tokens separate from inputTokens, thoughtTokens included in outputTokens (Antigravity).
			in += cached
		case thought > 0 && in+out+thought == total:
			out += thought
		case cached > 0 && thought > 0 && in+cached+out+thought == total:
			in += cached
			out += thought
		}
	}
	var inPtr, outPtr *int64
	if u.InputTokens != nil || (in > 0 && (u.CachedReadTokens != nil || u.CachedWriteTokens != nil)) {
		v := in
		inPtr = &v
	}
	if u.OutputTokens != nil || (out > 0 && u.ThoughtTokens != nil) {
		v := out
		outPtr = &v
	}
	return connector.JobTotals{InputTokens: inPtr, OutputTokens: outPtr}, inPtr != nil || outPtr != nil
}

// acpUpdate is the part of a `session/update` the reader needs.
type acpUpdate struct {
	SessionUpdate string `json:"sessionUpdate"`
	Content       struct {
		Type string `json:"type"`
		Text string `json:"text"`
	} `json:"content"`
}

func (r *acpResult) Line(line []byte) {
	var m acpMessage
	if json.Unmarshal(line, &m) != nil {
		return
	}
	switch {
	case m.Method == "session/update":
		var p struct {
			Update acpUpdate `json:"update"`
		}
		if json.Unmarshal(m.Params, &p) != nil {
			return
		}
		switch p.Update.SessionUpdate {
		case "agent_message_chunk":
			if p.Update.Content.Type != "text" {
				return
			}
			if strings.HasPrefix(p.Update.Content.Text, acpCancelled) {
				// A poke cancelled the turn: what follows is the next one's.
				r.text.Reset()
				return
			}
			r.text.WriteString(p.Update.Content.Text)
		case "tool_call", "tool_call_update", "user_message_chunk":
			// A message before a tool call is not the last one.
			r.text.Reset()
		}
	case m.Method == "" && m.ID != nil && m.Error != nil:
		r.ok, r.reply, r.errMsg = true, "", acpError(m.Error.Message)
	case m.Method == "" && m.ID != nil && len(m.Result) > 0:
		var res struct {
			StopReason string    `json:"stopReason"`
			Usage      *acpUsage `json:"usage"`
		}
		if json.Unmarshal(m.Result, &res) != nil || res.StopReason == "" {
			// `session/load`'s answer ends the replay of a resumed
			// conversation (#Q4649): its last message is not this run's.
			r.text.Reset()
			return
		}
		text := strings.TrimSpace(r.text.String())
		r.ok, r.reply, r.errMsg = true, text, ""
		switch {
		case acpFailed(text, res.Usage != nil):
			r.reply, r.errMsg = "", acpError(strings.TrimPrefix(text, "Error: "))
		case res.StopReason == "refusal":
			r.reply, r.errMsg = "", "refusal: "+orDefault(text, "the model refused the prompt")
		case res.StopReason == "max_tokens":
			r.reply, r.errMsg = "", "context_limit: "+orDefault(text, "the model reached its token limit")
		}
		if res.StopReason != "cancelled" {
			// Clear the completed turn's text so a queued follow-up turn
			// starts fresh, while leaving a cancelled turn's buffer intact
			// for Copilot (whose cancelled response precedes the winning
			// turn's end_turn response with no chunks between them).
			r.text.Reset()
		}
		if totals, ok := acpUsageTotals(res.Usage); ok {
			r.totals = totals
			r.usage = true
		}
	}
}

// acpCancelled starts the chunk Copilot writes when a prompt cancels the
// running turn (#Q4645's recording).
const acpCancelled = "Info: Operation cancelled by user"

/*
acpFailed is whether a turn's text is an ACP CLI's own error rather than a
reply: `Error: ` with no usage (the turn made no model call), or, past a
model call, `Error: Execution failed:` or a quota error, which a turn that
ran out mid-way ends on.
*/
func acpFailed(text string, usage bool) bool {
	if !strings.HasPrefix(text, "Error: ") {
		return false
	}
	rest := strings.TrimPrefix(text, "Error: ")
	return !usage || strings.HasPrefix(rest, "Execution failed:") || (acpQuota.MatchString(rest) || contextLimitError.MatchString(rest)) && !strings.Contains(rest, "\n")
}

// acpQuota is how ACP agents name a request refused for quota.
var acpQuota = regexp.MustCompile(`(?i)quota|\b402\b|resource_exhausted`)

// acpError is the error result's text, `quota_exceeded: ` first when the
// message names the quota, or `context_limit: ` when it names a context-window
// overflow (#Q4982).
func acpError(message string) string {
	message = strings.TrimSpace(message)
	if acpQuota.MatchString(message) && !strings.HasPrefix(message, "quota_exceeded:") {
		return "quota_exceeded: " + message
	}
	return normalizeContextLimit(message)
}

func orDefault(s, d string) string {
	if s == "" {
		return d
	}
	return s
}

func (r *acpResult) Final() (string, bool, bool) {
	if r.errMsg != "" {
		return r.errMsg, true, r.ok
	}
	return r.reply, false, r.ok
}

func (r *acpResult) Totals() (connector.JobTotals, bool) { return r.totals, r.usage }

// lineSplitter splits a stream into lines for a reader, skipping the rest of
// a line past maxResultLine.
type lineSplitter struct {
	partial []byte
	skip    bool
}

func (s *lineSplitter) write(p []byte, line func([]byte)) {
	rest := p
	for len(rest) > 0 {
		i := bytes.IndexByte(rest, '\n')
		if i < 0 {
			s.hold(rest)
			break
		}
		s.hold(rest[:i])
		if !s.skip {
			line(bytes.TrimRight(s.partial, "\r"))
		}
		s.partial, s.skip = s.partial[:0], false
		rest = rest[i+1:]
	}
}

func (s *lineSplitter) hold(b []byte) {
	if s.skip {
		return
	}
	if len(s.partial)+len(b) > maxResultLine {
		s.partial, s.skip = s.partial[:0], true
		return
	}
	s.partial = append(s.partial, b...)
}

/*
lineMerger is the job's stdout log on an ACP run: the agent's lines, and Bay's
own lines written only between two of the agent's, so a line Bay sends never
lands inside one the pipe delivered in pieces.

A message's streamed chunks are one log line (#Q4910): an ACP agent sends its
reply and its thinking a few words per `session/update`
(`agent_message_chunk`, `agent_thought_chunk`), so a run of a few hundred
tool calls wrote thousands of lines of a few words each, and filled the log's
cap in two hours. Consecutive chunks of one kind, one session and one
`messageId` are held and written as one `session/update` carrying their
joined text, when the next other line comes, when Bay writes a line of its
own, after chunkGroupAge or past chunkGroupBytes, and at the end. A chunk
starting with acpCancelled is never merged with its neighbours: Lore shows it
as a line of its own. The reply and the cost are read from the stream before
it is merged (acpResult), so they do not depend on this.

A line longer than partialLineMax is not held whole: what came is written as
it came, and Bay's lines wait for its end, as before the merging. A chat
session's log is not merged (passChunks): chat streams its reply from it.
*/
type lineMerger struct {
	mu sync.Mutex
	w  io.Writer
	// passChunks writes every chunk as it comes, unmerged: a chat session
	// streams its reply from the log, a few words at a time (#Q4910).
	passChunks bool
	// part is the agent's line still being received.
	part []byte
	// mid is set while a line too long to hold is passed through as it comes.
	mid  bool
	held [][]byte
	// group is the chunks held for one line.
	group *chunkGroup
	// now is the clock, swapped by tests.
	now func() time.Time
}

// chunkGroup is consecutive chunks of one message.
type chunkGroup struct {
	key   string
	first []byte
	count int
	text  strings.Builder
	since time.Time
}

const (
	// partialLineMax is the longest agent line the merger holds before
	// passing it through as it comes.
	partialLineMax = 256 << 10
	// chunkGroupBytes is the most text one merged line carries.
	chunkGroupBytes = 32 << 10
	// chunkGroupAge is how long a message's chunks are held before what came
	// is written, so a long message still shows while it is written.
	chunkGroupAge = 2 * time.Second
)

func (m *lineMerger) clock() time.Time {
	if m.now != nil {
		return m.now()
	}
	return time.Now()
}

func (m *lineMerger) Write(p []byte) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	n := len(p)
	for len(p) > 0 {
		i := bytes.IndexByte(p, '\n')
		if m.mid {
			// A line too long to hold: passed through to its end.
			if i < 0 {
				_, _ = m.w.Write(p)
				break
			}
			_, _ = m.w.Write(p[:i+1])
			p = p[i+1:]
			m.mid = false
			m.flushHeld()
			continue
		}
		if i < 0 {
			if len(m.part)+len(p) > partialLineMax {
				m.flushGroup()
				_, _ = m.w.Write(m.part)
				_, _ = m.w.Write(p)
				m.part = m.part[:0]
				m.mid = true
				break
			}
			m.part = append(m.part, p...)
			break
		}
		line := p[:i+1]
		if len(m.part) > 0 {
			line = append(append([]byte{}, m.part...), line...)
			m.part = m.part[:0]
		}
		p = p[i+1:]
		m.line(line)
	}
	return n, nil
}

// line takes one whole line of the agent's: a chunk joins its group, any
// other line ends it.
func (m *lineMerger) line(line []byte) {
	key, text, ok := chunkOf(line)
	if !ok || m.passChunks {
		m.flushGroup()
		_, _ = m.w.Write(line)
		m.flushHeld()
		return
	}
	g := m.group
	if g != nil && (g.key != key || g.text.Len()+len(text) > chunkGroupBytes ||
		m.clock().Sub(g.since) >= chunkGroupAge) {
		m.flushGroup()
		g = nil
	}
	if strings.HasPrefix(text, acpCancelled) {
		// Its own line, never the start of the next turn's reply.
		m.flushGroup()
		_, _ = m.w.Write(line)
		m.flushHeld()
		return
	}
	if g == nil {
		g = &chunkGroup{key: key, first: append([]byte{}, line...), since: m.clock()}
		m.group = g
	}
	g.count++
	g.text.WriteString(text)
}

// flushGroup writes the held chunks as one line: the first chunk as it came
// when it is alone, else the first chunk carrying the joined text.
func (m *lineMerger) flushGroup() {
	g := m.group
	if g == nil {
		return
	}
	m.group = nil
	if g.count == 1 {
		_, _ = m.w.Write(g.first)
		return
	}
	var msg map[string]any
	if json.Unmarshal(g.first, &msg) != nil {
		_, _ = m.w.Write(g.first)
		return
	}
	params, _ := msg["params"].(map[string]any)
	update, _ := params["update"].(map[string]any)
	content, _ := update["content"].(map[string]any)
	if content == nil {
		_, _ = m.w.Write(g.first)
		return
	}
	content["text"] = g.text.String()
	_, _ = m.w.Write(acpLine(msg))
	m.flushHeld()
}

// chunkOf reads a line as a message chunk: its group key (kind, session and
// message id) and its text. Only a text chunk is one.
func chunkOf(line []byte) (key, text string, ok bool) {
	if !bytes.Contains(line, []byte(`_chunk"`)) {
		return "", "", false
	}
	var m struct {
		Method string `json:"method"`
		Params struct {
			SessionID string `json:"sessionId"`
			Update    struct {
				SessionUpdate string `json:"sessionUpdate"`
				MessageID     string `json:"messageId"`
				Content       struct {
					Type string `json:"type"`
					Text string `json:"text"`
				} `json:"content"`
			} `json:"update"`
		} `json:"params"`
	}
	if json.Unmarshal(line, &m) != nil || m.Method != "session/update" {
		return "", "", false
	}
	u := m.Params.Update
	if u.SessionUpdate != "agent_message_chunk" && u.SessionUpdate != "agent_thought_chunk" {
		return "", "", false
	}
	if u.Content.Type != "text" {
		return "", "", false
	}
	return u.SessionUpdate + "\x00" + m.Params.SessionID + "\x00" + u.MessageID, u.Content.Text, true
}

// own writes one of Bay's lines, now or once the agent's line ends.
func (m *lineMerger) own(line []byte) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if m.mid {
		m.held = append(m.held, line)
		return
	}
	m.flushGroup()
	_, _ = m.w.Write(line)
}

// end writes what is still held, the agent having written its last byte.
func (m *lineMerger) end() {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.flushGroup()
	if len(m.part) > 0 {
		_, _ = m.w.Write(m.part)
		m.part = m.part[:0]
		m.mid = true
	}
	if m.mid {
		_, _ = m.w.Write([]byte("\n"))
		m.mid = false
	}
	m.flushHeld()
}

func (m *lineMerger) flushHeld() {
	for _, line := range m.held {
		_, _ = m.w.Write(line)
	}
	m.held = nil
}
