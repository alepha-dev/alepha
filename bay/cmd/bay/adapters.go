package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

/*
Agent adapters (#Q4219): the one place an agent CLI is named.

A job's spec names an adapter by `agent`; Bay finds its binary on the jobs
user's PATH and builds the command line from the adapter's template, so
nothing Lore sends is ever an argument list. The log is the agent's raw
stdout and stderr and the status its exit code; the one thing Bay reads from
what it prints is its final reply (#Q4288), which the adapter's Result finds
in the stream and the terminal ack carries.

An adapter is:
  - the binary, and the directories under the user's home an installer puts
    it in (on top of the system's);
  - the arguments that print its version;
  - the arguments of a non-interactive run: the prompt, the model when the
    spec names one (left out, the CLI's own default applies), and the flag
    that lets it work unattended in its directory;
  - how it is given Lore's MCP server: the endpoint, with
    `Authorization: Bearer ${LORE_JOB_KEY}`. The key itself travels in the
    run's environment only, which the CLI expands in its MCP config, so
    it is never on a command line `ps` shows nor in a file;
  - the variables an agent account may sign it in with (#Q4639);
  - the environment it runs with beyond the job's own;
  - how its final reply is read from its stream (Result).

Claude Code and GitHub Copilot CLI (#Q4647) are the adapters since Gemini CLI
went (#Q4639). Copilot is driven over ACP (jobacp.go): its run is a JSON-RPC
session on its stdin and stdout, not a prompt on its command line, and Lore's
server reaches it in `session/new`, the key in a header.
*/
type agentAdapter struct {
	// Name is what a spec's `agent` says, and what the inventory reports.
	Name string
	// Binary is the executable looked up on the jobs user's PATH.
	Binary string
	// HomeBin is where its installers put the binary, under the user's home.
	HomeBin []string
	// VersionArgs print its version.
	VersionArgs []string
	// Env is set on every run of it.
	Env []string
	// AccountEnv is the closed list of variables an agent account signs the
	// CLI in with (#Q4639): a spec naming any other is refused.
	AccountEnv []string
	// Args is the command line of a run. `mcp` is nil for a run that is
	// given no MCP server (a check).
	Args func(run agentRun) []string
	// Prepare writes what a run needs outside its workspace, answering the
	// environment that points the CLI at it and how to remove it. Nil when
	// the CLI takes everything on its command line.
	Prepare func(run agentRun) (env []string, cleanup func(), err error)
	// Sessions says the CLI starts and resumes a named conversation
	// (#Q4250); without it a run's session is ignored, and every turn is new.
	Sessions bool
	// Messages says the CLI reads user messages on its stdin while it runs
	// (#Q4456): a stream run of it takes its prompt as the first one, and a
	// `job-message` writes the next. Without it a job takes none.
	Messages bool
	// JSON says the CLI prints a single JSON result for a chat agent's run
	// (#Q4250); without it such a run is refused.
	JSON bool
	// ACP says the CLI is driven over the Agent Client Protocol (#Q4647):
	// Args start it as an ACP server, and the prompt, Lore's server and the
	// key go in the protocol (jobacp.go), never on its command line nor in
	// its environment.
	ACP bool
	// ACPModel says the model is selected over ACP (`session/set_model`)
	// instead of via a command-line flag (#Q4877).
	ACPModel bool
	// Result reads a run's final reply from its stdout (#Q4288): a fresh
	// reader per run. Nil for a CLI whose reply Bay cannot read.
	Result func() resultReader
}

// hostAuthOnly is whether this adapter signs in exclusively on the host
// (no per-job agent account variables).
func (a agentAdapter) hostAuthOnly() bool { return len(a.AccountEnv) == 0 }

// agentRun is what an adapter builds a run from.
type agentRun struct {
	Prompt string
	Model  string
	// MCPURL is Lore's MCP endpoint; empty for a run with no MCP server.
	MCPURL string
	// JSON asks for the CLI's single JSON result instead of its stream
	// (#Q4250): a chat agent's answer is read from it when the job ends.
	JSON bool
	// SessionID names the conversation the run starts, or continues when
	// Resume is set (#Q4250), on a CLI whose adapter has Sessions.
	SessionID string
	Resume    bool
	// Input says the prompt goes on stdin as the first stream-json user
	// message rather than on the command line (#Q4456), on a CLI whose
	// adapter has Messages: never a JSON run, never a check.
	Input bool
	// PartialMessages enables incremental text streaming (`--include-partial-messages`
	// on Claude Code) for persistent chat sessions (#Q4892, #Q4894).
	PartialMessages bool
}

// jobKeyEnv is the variable the job key travels in, which the adapters'
// MCP configs reference.
const jobKeyEnv = "LORE_JOB_KEY"

// mcpServerName is the name Lore's MCP server takes in every agent's config.
const mcpServerName = "lore"

var agentAdapters = map[string]agentAdapter{
	// Google Antigravity CLI (`agy`, #Q4877), over ACP (`agy acp`):
	// runs on the host's own Google AI Pro / Ultra login (host-auth only,
	// no per-job agent account variables), selects models via ACP
	// `session/set_model`, and resumes conversations via `session/load`.
	"antigravity": {
		Name:        "antigravity",
		Binary:      "agy",
		HomeBin:     []string{".local/bin", "bin"},
		VersionArgs: []string{"--version"},
		Sessions:    true,
		Messages:    true,
		JSON:        true,
		ACP:         true,
		ACPModel:    true,
		Result:      func() resultReader { return &acpResult{} },
		Args: func(run agentRun) []string {
			return []string{"acp", "--dangerously-skip-permissions", "--disable-telemetry"}
		},
	},
	// Claude Code (`claude`): `-p` runs one prompt and exits; stream-json
	// makes each message and tool call a line of the log as it happens. The
	// MCP config is inline JSON, and `--strict-mcp-config` keeps any other
	// the jobs user has configured out of the run.
	"claude": {
		Name:        "claude",
		Binary:      "claude",
		HomeBin:     []string{".local/bin", ".claude/local", ".npm-global/bin", "bin"},
		VersionArgs: []string{"--version"},
		// Telemetry and update checks: nothing a job needs.
		Env: []string{"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1", "DISABLE_AUTOUPDATER=1"},
		// A subscription token from `claude setup-token`, or an API key.
		AccountEnv: []string{"CLAUDE_CODE_OAUTH_TOKEN", "ANTHROPIC_API_KEY"},
		Sessions:   true,
		Messages:   true,
		JSON:       true,
		Result:     func() resultReader { return &claudeResult{} },
		Args: func(run agentRun) []string {
			args := []string{"-p", run.Prompt, "--output-format", "stream-json", "--verbose",
				"--permission-mode", "bypassPermissions"}
			if run.Input {
				// The prompt is the first line of stdin, and every message a
				// member sends is replayed on stdout as it is read.
				args = []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json",
					"--verbose", "--replay-user-messages", "--permission-mode", "bypassPermissions"}
				if run.PartialMessages {
					args = append(args, "--include-partial-messages")
				}
			}
			if run.JSON {
				// One JSON object at the end, its `result` the answer.
				args = []string{"-p", run.Prompt, "--output-format", "json",
					"--permission-mode", "bypassPermissions"}
			}
			if run.Model != "" {
				args = append(args, "--model", run.Model)
			}
			if run.SessionID != "" && run.Resume {
				args = append(args, "--resume", run.SessionID)
			} else if run.SessionID != "" {
				args = append(args, "--session-id", run.SessionID)
			}
			if run.MCPURL != "" {
				args = append(args, "--mcp-config", string(claudeMCPConfig(run.MCPURL)), "--strict-mcp-config")
			}
			return args
		},
	},
	// GitHub Copilot CLI (`copilot`, #Q4647), over ACP (`--acp`, #Q4645):
	// `--allow-all-tools` lets it work unattended (it then asks no
	// permission), `--disable-builtin-mcps` keeps its own GitHub server out
	// (a job reaches GitHub with its own token, through gh), and
	// `--secret-env-vars` takes the account's token out of what its shell
	// and its MCP servers see. Sessions over ACP's `session/load` (#Q4649,
	// jobacp.go), and a JSON run is its stream, whose reply copilotResult
	// reads as for any run.
	"copilot": {
		Name:        "copilot",
		Binary:      "copilot",
		HomeBin:     []string{".npm-global/bin", ".local/bin", "bin"},
		VersionArgs: []string{"--version"},
		Env:         []string{"COPILOT_AUTO_UPDATE=false"},
		// A fine-grained GitHub token with the Copilot permission: first in
		// Copilot's credential order, before GH_TOKEN, GITHUB_TOKEN and a
		// stored login.
		AccountEnv: []string{"COPILOT_GITHUB_TOKEN"},
		Sessions:   true,
		Messages:   true,
		JSON:       true,
		ACP:        true,
		Result:     func() resultReader { return &acpResult{} },
		Args: func(run agentRun) []string {
			args := []string{"--acp", "--allow-all-tools", "--no-ask-user", "--no-auto-update",
				"--disable-builtin-mcps", "--secret-env-vars=COPILOT_GITHUB_TOKEN"}
			if run.Model != "" {
				args = append(args, "--model", run.Model)
			}
			return args
		},
	},
}

// adapterFor answers the adapter a spec names, or the list of the ones this
// bay has.
func adapterFor(name string) (agentAdapter, error) {
	if a, ok := agentAdapters[name]; ok {
		return a, nil
	}
	return agentAdapter{}, fmt.Errorf("unknown agent %q: this bay runs %s", name, strings.Join(adapterNames(), ", "))
}

func adapterNames() []string {
	names := make([]string, 0, len(agentAdapters))
	for name := range agentAdapters {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}

// claudeMCPConfig is Claude Code's MCP config: Lore's server and nothing
// else, the key expanded from the run's environment.
func claudeMCPConfig(url string) []byte {
	raw, _ := json.Marshal(map[string]any{
		"mcpServers": map[string]any{
			mcpServerName: map[string]any{
				"type":    "http",
				"url":     url,
				"headers": map[string]string{"Authorization": "Bearer ${" + jobKeyEnv + "}"},
			},
		},
	})
	return raw
}

/*
writeRunFile writes a file a run reads, outside its workspace: a fresh,
randomly named file in the system's temporary directory (O_EXCL, so nothing
planted there is followed), readable by the jobs user. It holds no secret,
only a reference to the key's variable.
*/
func writeRunFile(pattern string, content []byte) (string, func(), error) {
	f, err := os.CreateTemp("", pattern)
	if err != nil {
		return "", nil, err
	}
	path := f.Name()
	cleanup := func() { _ = os.Remove(path) }
	if _, err := f.Write(content); err != nil {
		f.Close()
		cleanup()
		return "", nil, err
	}
	if err := f.Close(); err != nil {
		cleanup()
		return "", nil, err
	}
	if err := os.Chmod(path, 0o644); err != nil {
		cleanup()
		return "", nil, err
	}
	return filepath.Clean(path), cleanup, nil
}

// jobTools are the tools beside the agent CLIs a job may need, which the
// inventory reports (#Q4220, #Q4639): docker, node and bun for a project's
// checks, git and gh for work on a repository, playwright-cli (#Q4346) for a
// build job's look at the screen it changed, cf (Cloudflare's CLI, #Q4254)
// for a deploy and lore for a prompt that asks for the CLI. The host's owner
// installs them by hand; Bay only reports them. Bay runs git for a job's
// source (#E173) and none of the others; every one but git is optional, and
// its absence fails no job.
//
// playwright-cli has no sign-in. Whether a browser is installed for it is not
// reported: where it finds one depends on its configuration (Playwright's own
// download, a channel, PLAYWRIGHT_BROWSERS_PATH), so a guess would read a
// working host as broken; the guide names the install step instead.
var jobTools = []string{"docker", "node", "bun", "git", "gh", "playwright-cli", "cf", "lore"}

/*
cfIsCloudflares tells Cloudflare's `cf` from another program installed under
the same name: Cloud Foundry's CLI is `cf` too, and prints `cf version 8.7.0`
where Cloudflare's prints `cf · v0.15.0` under its mark. A version from the
wrong program would read as the right tool installed.
*/
func cfIsCloudflares(out string) bool {
	lower := strings.ToLower(out)
	return strings.Contains(lower, "cloudflare") || strings.Contains(out, "cf · v")
}
