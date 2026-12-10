package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"regexp"
	"slices"
	"strings"
)

/*
jobSpec is what a `job-run` asks this machine to run, pulled by command id
(#Q3983). It is structured on purpose and is never an argument list: Bay
builds the command line from these fields and the adapter the spec names
(adapters.go), so a field that arrives with a value this file does not accept
refuses the whole job, and nothing Lore sends is executed as written.

Unknown fields refuse the spec too (DisallowUnknownFields): a Lore that sends
a field this Bay does not know is asking for something this Bay would not do.
*/
type jobSpec struct {
	// Kind is `agent` (a prompt run in a workspace) or `check` (the
	// capability check: the agent's version, then a one-line prompt, with
	// no workspace and no MCP server).
	Kind string `json:"kind"`
	// Agent names the adapter: `claude` (#Q4219).
	Agent string `json:"agent"`
	// AgentAccount is how the agent CLI signs in (#Q4639): one environment
	// variable from the adapter's closed list, and its value, given to the
	// agent's process only. Absent, the agent uses the host's own sign-in, as
	// before; Lore sends it to a bay whose inventory says `agentAccounts`.
	AgentAccount *jobAgentAccount `json:"agentAccount,omitempty"`
	// Model is passed to the agent when present; absent, its own default
	// applies.
	Model string `json:"model,omitempty"`
	// Project and Workspace name the directory an agent job runs in,
	// `<jobs base>/<project>/<workspace>` (#Q4218): created on first use and
	// kept between runs of the same work.
	Project   string `json:"project,omitempty"`
	Workspace string `json:"workspace,omitempty"`
	// Source is the code the job finds when it starts (#E173): none, a
	// read-only checkout, or a worktree to change, prepared by Bay from the
	// project's mirror (sources.go). Absent, it is none.
	Source *jobSource `json:"source,omitempty"`
	// Key is the job key: the credential Lore's MCP takes, and nothing
	// else. Revoked by Lore when the job ends. It reaches the agent in its
	// environment only.
	Key string `json:"key,omitempty"`
	// MCPURL is Lore's MCP endpoint, given to the agent with the key.
	MCPURL string `json:"mcpUrl,omitempty"`
	// Output is `json` for a job whose answer is read when it ends (a chat
	// agent's turn, #Q4250): the CLI prints one JSON result instead of its
	// stream. Empty is the stream.
	Output string `json:"output,omitempty"`
	// Session is the conversation the run starts or resumes (#Q4250), for
	// an adapter that keeps sessions; others ignore it.
	Session *jobSession `json:"session,omitempty"`
	// Prompt is the rendered prompt of an agent job. A check takes none: Bay
	// asks its own fixed question.
	Prompt         string `json:"prompt,omitempty"`
	TimeoutSeconds int    `json:"timeoutSeconds"`
	// IdleSeconds is how long an agent job may write nothing before Bay
	// pokes it, and then kills it (#Q4718, jobidle.go). Absent is
	// defaultJobIdleSeconds. Lore sends it to a bay whose inventory says
	// `idleGuard`.
	IdleSeconds int `json:"idleSeconds,omitempty"`
	// GitHub is the job's GitHub credential (#Q4361): an installation token
	// for the job's repository, its expiry and the App's bot. Absent, the
	// job uses the jobs user's own gh login, as before (jobgithub.go).
	GitHub *jobGitHub `json:"github,omitempty"`
	// Lane is the lane Lore runs the job in (#Q4586): `write` for a job
	// that changes code, whatever its source, `read` for one that does not.
	// Lore sends it to a bay whose inventory says `lanes`; absent, the
	// source decides (lane).
	Lane string `json:"lane,omitempty"`
}

// jobAgentAccount is a job's agent account: the variable the agent CLI reads
// its credential from, and the credential. Its value never reaches a command
// line, a file or the log (redact.go).
type jobAgentAccount struct {
	Env   string `json:"env"`
	Value string `json:"value"`
}

// accountValuePattern is a credential's value: printable ASCII with no space,
// so it never splits a line or an environment entry, and no quote or
// backslash, which a JSON log would escape past the redaction; long enough
// that redacting it from a log never blanks ordinary words.
var accountValuePattern = regexp.MustCompile(`^[\x21\x23-\x5b\x5d-\x7e]+$`)

// validate refuses an account the spec's adapter does not read.
func (a *jobAgentAccount) validate(adapter agentAdapter) error {
	if a == nil {
		return nil
	}
	if adapter.hostAuthOnly() {
		return fmt.Errorf("%s takes no agent account: it signs in on the host", adapter.Name)
	}
	if !slices.Contains(adapter.AccountEnv, a.Env) {
		return fmt.Errorf("the agent account's variable %q is not one %s reads (%s)", a.Env, adapter.Name, strings.Join(adapter.AccountEnv, ", "))
	}
	if len(a.Value) < 16 || len(a.Value) > 4096 || !accountValuePattern.MatchString(a.Value) {
		return errors.New("the agent account's value is not a credential this bay passes to an agent")
	}
	return nil
}

// secret is the value to redact, empty without an account.
func (a *jobAgentAccount) secret() string {
	if a == nil {
		return ""
	}
	return a.Value
}

// jobSession is a run's conversation: a uuid Lore minted, new until a job that
// used it ended done.
type jobSession struct {
	ID     string `json:"id"`
	Resume bool   `json:"resume,omitempty"`
}

var sessionPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)

const (
	jobKindAgent = "agent"
	jobKindCheck = "check"

	// maxJobPrompt bounds a prompt: it travels as one argument to the agent,
	// and a prompt this long is a bug or an attack, not a task.
	maxJobPrompt = 128 << 10
	// The bounds on a job's time. A check is a short wait.
	minJobTimeoutSeconds = 10
	// Twelve hours: an epic worked end to end can run most of a day (#Q4328).
	maxJobTimeoutSeconds = 12 * 3600
	maxCheckTimeout      = 300

	// checkPrompt is the whole of what a capability check asks: one short
	// answer, which tells the agent is installed AND signed in.
	checkPrompt = "reply OK"
)

var (
	// modelPattern is a model name passed to an agent: an alias (`opus`,
	// `sonnet[1m]`) or an id (`claude-opus-5-5`),
	// never a leading dash or anything a shell or flag parser would read.
	modelPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9.\-]{0,79}(?:\[1m\])?$`)
	// namePattern is a project slug or a workspace key: one path segment, no
	// leading dot or dash, so it can neither climb out of the jobs base nor
	// read as an option.
	namePattern = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,62}$`)
	// keyPattern is a job key as Lore mints it.
	keyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,256}$`)
)

/*
parseJobSpec decodes and validates a pulled spec against the sink this
machine is connected to. Every URL in it must be on that sink's origin: the
job key goes to Lore, and to nothing else.
*/
func parseJobSpec(raw []byte, sink string) (jobSpec, error) {
	var spec jobSpec
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&spec); err != nil {
		return jobSpec{}, fmt.Errorf("the job spec is not one this bay reads: %w", err)
	}
	if dec.More() {
		return jobSpec{}, errors.New("the job spec holds more than one document")
	}
	if err := spec.validate(sink); err != nil {
		return jobSpec{}, err
	}
	return spec, nil
}

func (spec jobSpec) validate(sink string) error {
	adapter, err := adapterFor(spec.Agent)
	if err != nil {
		return err
	}
	if err := spec.AgentAccount.validate(adapter); err != nil {
		return err
	}
	if spec.Model != "" && !modelPattern.MatchString(spec.Model) {
		return fmt.Errorf("%q is not a model name this bay passes to an agent", spec.Model)
	}
	switch spec.Kind {
	case jobKindAgent:
		if !namePattern.MatchString(spec.Project) {
			return fmt.Errorf("the project %q is not a directory name this bay uses", spec.Project)
		}
		if !namePattern.MatchString(spec.Workspace) {
			return fmt.Errorf("the workspace %q is not a directory name this bay uses", spec.Workspace)
		}
		if !keyPattern.MatchString(spec.Key) {
			return errors.New("an agent job carries a job key")
		}
		if err := sameOrigin(spec.MCPURL, sink); err != nil {
			return fmt.Errorf("the MCP URL: %w", err)
		}
		if strings.TrimSpace(spec.Prompt) == "" {
			return errors.New("an agent job carries a prompt")
		}
		if len(spec.Prompt) > maxJobPrompt {
			return fmt.Errorf("the prompt is %d bytes, over the %d this bay passes to an agent", len(spec.Prompt), maxJobPrompt)
		}
		if strings.ContainsRune(spec.Prompt, 0) {
			return errors.New("the prompt holds a NUL byte")
		}
		if spec.TimeoutSeconds < minJobTimeoutSeconds || spec.TimeoutSeconds > maxJobTimeoutSeconds {
			return fmt.Errorf("timeoutSeconds %d is outside %d to %d", spec.TimeoutSeconds, minJobTimeoutSeconds, maxJobTimeoutSeconds)
		}
		if spec.IdleSeconds != 0 && (spec.IdleSeconds < minJobIdleSeconds || spec.IdleSeconds > maxJobTimeoutSeconds) {
			return fmt.Errorf("idleSeconds %d is outside %d to %d", spec.IdleSeconds, minJobIdleSeconds, maxJobTimeoutSeconds)
		}
		if err := spec.Source.validate(); err != nil {
			return fmt.Errorf("the source: %w", err)
		}
		if spec.Output != "" && spec.Output != "json" {
			return fmt.Errorf("unknown output %q: this bay prints json or the stream", spec.Output)
		}
		// A chat agent's run (#Q4250) on a CLI that has none, refused behind
		// Lore's own refusal (#Q4647). Every adapter has both since #Q4649.
		if spec.Output == "json" && !adapter.JSON {
			return fmt.Errorf("%s runs no JSON run", adapter.Name)
		}
		if spec.Session != nil && !adapter.Sessions {
			return fmt.Errorf("%s runs no session", adapter.Name)
		}
		if spec.Session != nil && !sessionPattern.MatchString(spec.Session.ID) {
			return errors.New("a session id is a lowercase uuid")
		}
		if err := spec.GitHub.validate(); err != nil {
			return err
		}
		if spec.GitHub != nil && spec.Source.mode() == sourceNone {
			return errors.New("a job with no source carries no GitHub token")
		}
		if spec.Lane != "" && spec.Lane != jobLaneWrite && spec.Lane != jobLaneRead && spec.Lane != jobLaneChat {
			return fmt.Errorf("unknown lane %q: this bay runs %s, %s and %s jobs", spec.Lane, jobLaneWrite, jobLaneRead, jobLaneChat)
		}
		if spec.Lane == jobLaneRead && spec.Source.mode() == sourceWrite {
			return errors.New("a job with a write source runs in the write lane")
		}
		if spec.Lane == jobLaneChat {
			if spec.Source.mode() == sourceWrite {
				return errors.New("a chat job cannot take a write source")
			}
			if spec.Output == "json" {
				return errors.New("a chat job runs as a stream, not json")
			}
			if spec.Session == nil {
				return errors.New("a chat job carries a session")
			}
			if !adapter.Messages || !adapter.Sessions {
				return fmt.Errorf("%s cannot run a chat job: it needs sessions and stdin messages", adapter.Name)
			}
		}
	case jobKindCheck:
		if adapter.ACP {
			// Lore sends no check since #Q4636, and an ACP CLI takes no
			// one-line prompt (#Q4647).
			return fmt.Errorf("%s runs no check: its host status comes from the inventory", adapter.Name)
		}
		// A check asks its fixed question with nothing in reach: no
		// workspace, no key, no MCP server, no prompt of Lore's.
		if spec.Project != "" || spec.Workspace != "" || spec.Key != "" || spec.MCPURL != "" || spec.Prompt != "" || spec.Source != nil || spec.Output != "" || spec.Session != nil || spec.GitHub != nil || spec.Lane != "" || spec.AgentAccount != nil || spec.IdleSeconds != 0 {
			return errors.New("a check carries no workspace, source, key, MCP URL, prompt, lane, agent account or idle window")
		}
		if spec.TimeoutSeconds < minJobTimeoutSeconds || spec.TimeoutSeconds > maxCheckTimeout {
			return fmt.Errorf("a check's timeoutSeconds %d is outside %d to %d", spec.TimeoutSeconds, minJobTimeoutSeconds, maxCheckTimeout)
		}
	default:
		return fmt.Errorf("unknown job kind %q: this bay runs %s and %s jobs", spec.Kind, jobKindAgent, jobKindCheck)
	}
	return nil
}

// sameOrigin refuses a URL that is not on the sink's scheme, host and port.
func sameOrigin(raw, sink string) error {
	u, err := url.Parse(raw)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") || u.User != nil {
		return fmt.Errorf("%q is not an http(s) URL", raw)
	}
	s, err := url.Parse(sink)
	if err != nil {
		return fmt.Errorf("the sink %q does not parse", sink)
	}
	if u.Scheme != s.Scheme || !strings.EqualFold(u.Host, s.Host) {
		return fmt.Errorf("%q is not on %s://%s, the Lore this bay is connected to", raw, s.Scheme, s.Host)
	}
	return nil
}

// agentRunOf is the run an adapter builds a spec's command line from.
func agentRunOf(spec jobSpec) agentRun {
	if spec.Kind == jobKindCheck {
		return agentRun{Prompt: checkPrompt, Model: spec.Model}
	}
	run := agentRun{Prompt: spec.Prompt, Model: spec.Model, MCPURL: spec.MCPURL, JSON: spec.Output == "json"}
	a, err := adapterFor(spec.Agent)
	if err == nil && a.Sessions && spec.Session != nil {
		run.SessionID, run.Resume = spec.Session.ID, spec.Session.Resume
	}
	run.Input = err == nil && a.Messages && !a.ACP && !run.JSON
	run.PartialMessages = spec.lane() == jobLaneChat
	return run
}
