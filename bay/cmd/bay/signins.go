package main

import (
	"context"
	"encoding/json"
	"fmt"
	"math"
	"os/user"
	"regexp"
	"strings"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
Sign-ins (#Q4256, #Q4877): whether the jobs user's tools are signed in, read
with each tool's own status command, as the jobs user, with no model call.

  - antigravity: `agy usage --json` (sign-in + quota buckets) and, when signed
    in, `agy models` (live model list);
  - claude: `claude auth status`, its JSON `loggedIn` and `email` (optional
    host login beside project Agent Accounts);
  - copilot: not probed until a non-interactive check distinct from bare `gh`
    auth is verified;
  - gh: `gh auth status --hostname github.com`, its exit status, and the
    account it names;
  - cf: `cf auth whoami`, its JSON `authenticated` and `email`;
  - lore: `lore project list`, which exits 3 when not authenticated;
  - git has no sign-in.

A status that cannot be read (no JSON where JSON was expected, a network
error) is unknown, never signed out: only a tool that says it is signed out
fails a job.

`lore` is the one tool that must NOT be signed in: a job's key reaches Lore's
MCP pinned to its project and its quest, and a CLI signed in on the jobs user
would give every job that account's whole rights. It is shown as a warning,
never required.
*/

// toolProbe is what a tool's non-interactive status probe reports.
type toolProbe struct {
	SignedIn *bool
	Account  string
	Quota    []connector.ToolQuota
	Models   []connector.ToolModel
}

const (
	maxToolQuota  = 8
	maxToolModels = 64
)

// probeTool answers whether a tool is signed in (nil when unknown or not
// applicable), its account, and any optional quota buckets or live models.
func (r *processRunner) probeTool(ctx context.Context, u *user.User, name string) toolProbe {
	yes, no := true, false
	switch name {
	case "antigravity":
		stdout, stderr, code, err := r.toolRun(ctx, u, "agy", []string{"usage", "--json"}, nil)
		if err != nil {
			return toolProbe{}
		}
		probe := parseAgyUsage(stdout, stderr, code)
		if probe.SignedIn != nil && *probe.SignedIn {
			if mOut, _, mCode, mErr := r.toolRun(ctx, u, "agy", []string{"models"}, nil); mErr == nil && mCode == 0 {
				probe.Models = parseAgyModels(mOut)
			}
		}
		return probe
	case "claude":
		stdout, _, _, err := r.toolRun(ctx, u, "claude", []string{"auth", "status"}, nil)
		if err != nil {
			return toolProbe{}
		}
		var status struct {
			LoggedIn *bool  `json:"loggedIn"`
			Email    string `json:"email"`
		}
		if json.Unmarshal([]byte(strings.TrimSpace(stdout)), &status) != nil || status.LoggedIn == nil {
			return toolProbe{}
		}
		if *status.LoggedIn {
			return toolProbe{SignedIn: &yes, Account: strings.TrimSpace(status.Email)}
		}
		return toolProbe{SignedIn: &no}
	case "gh":
		stdout, stderr, code, err := r.toolRun(ctx, u, "gh", []string{"auth", "status", "--hostname", "github.com"}, nil)
		if err != nil {
			return toolProbe{}
		}
		if code != 0 {
			return toolProbe{SignedIn: &no}
		}
		if m := ghAccountPattern.FindStringSubmatch(stdout + "\n" + stderr); m != nil {
			return toolProbe{SignedIn: &yes, Account: m[1]}
		}
		return toolProbe{SignedIn: &yes}
	case "cf":
		stdout, _, _, err := r.toolRun(ctx, u, "cf", []string{"auth", "whoami"}, nil)
		if err != nil {
			return toolProbe{}
		}
		var whoami struct {
			Authenticated *bool  `json:"authenticated"`
			Email         string `json:"email"`
		}
		if json.Unmarshal([]byte(strings.TrimSpace(stdout)), &whoami) != nil || whoami.Authenticated == nil {
			return toolProbe{}
		}
		if *whoami.Authenticated {
			return toolProbe{SignedIn: &yes, Account: whoami.Email}
		}
		return toolProbe{SignedIn: &no}
	case "lore":
		_, _, code, err := r.toolRun(ctx, u, "lore", []string{"project", "list", "--output", "json"}, nil)
		switch {
		case err != nil:
			return toolProbe{}
		case code == 0:
			return toolProbe{SignedIn: &yes}
		case code == 3:
			return toolProbe{SignedIn: &no}
		}
		return toolProbe{}
	}
	return toolProbe{}
}

// parseAgyUsage decodes `agy usage --json` into sign-in status and quota buckets.
func parseAgyUsage(stdout, stderr string, code int) toolProbe {
	yes, no := true, false
	var res struct {
		Status  string `json:"status"`
		Error   string `json:"error"`
		Message string `json:"message"`
		Command *struct {
			Data *struct {
				Groups []struct {
					Name    string `json:"name"`
					Buckets []struct {
						ID                string   `json:"id"`
						Name              string   `json:"name"`
						Window            string   `json:"window"`
						RemainingFraction *float64 `json:"remaining_fraction"`
						ResetTime         string   `json:"reset_time"`
					} `json:"buckets"`
				} `json:"groups"`
			} `json:"data"`
		} `json:"command"`
	}
	parsed := json.Unmarshal([]byte(strings.TrimSpace(stdout)), &res) == nil
	if code == 0 && parsed && res.Status == "SUCCESS" {
		var quota []connector.ToolQuota
		if res.Command != nil && res.Command.Data != nil {
			for _, g := range res.Command.Data.Groups {
				groupName := cut(strings.TrimSpace(g.Name), 40)
				// Place shorter windows (5h) ahead of weekly inside each group
				// so compact summaries lead with the immediate limit.
				ordered := make([]int, 0, len(g.Buckets))
				for i, b := range g.Buckets {
					if strings.EqualFold(strings.TrimSpace(b.Window), "5h") {
						ordered = append(ordered, i)
					}
				}
				for i, b := range g.Buckets {
					if !strings.EqualFold(strings.TrimSpace(b.Window), "5h") {
						ordered = append(ordered, i)
					}
				}
				for _, idx := range ordered {
					if len(quota) >= maxToolQuota {
						break
					}
					b := g.Buckets[idx]
					if b.RemainingFraction == nil {
						continue
					}
					rem := math.Max(0, math.Min(1, *b.RemainingFraction))
					used := int(math.Round((1 - rem) * 100))
					label := strings.TrimSpace(b.Window)
					if label == "" {
						label = strings.TrimSpace(b.Name)
					}
					if label == "" {
						label = strings.TrimSpace(b.ID)
					}
					if label == "" {
						continue
					}
					quota = append(quota, connector.ToolQuota{
						Label:       cut(label, 40),
						Group:       groupName,
						UsedPercent: used,
						ResetsAt:    cut(strings.TrimSpace(b.ResetTime), 40),
					})
				}
				if len(quota) >= maxToolQuota {
					break
				}
			}
		}
		return toolProbe{SignedIn: &yes, Quota: quota}
	}
	combined := strings.ToLower(stdout + "\n" + stderr + "\n" + res.Error + "\n" + res.Message)
	if agyAuthFailurePattern.MatchString(combined) {
		return toolProbe{SignedIn: &no}
	}
	return toolProbe{}
}

// agyAuthFailurePattern matches explicit unauthenticated responses from `agy usage --json`.
var agyAuthFailurePattern = regexp.MustCompile(`not logged in|not authenticated|unauthenticated|login required|please log in|no credentials|agy acp --login|authentication required|invalid_grant|sign in`)

// parseAgyModels decodes non-TTY `agy models` output (`<id>\t<label>` lines).
func parseAgyModels(stdout string) []connector.ToolModel {
	var models []connector.ToolModel
	seen := map[string]bool{}
	for _, rawLine := range strings.Split(stdout, "\n") {
		line := strings.TrimRight(rawLine, "\r")
		if strings.TrimSpace(line) == "" {
			continue
		}
		id, label, hasTab := strings.Cut(line, "\t")
		id = strings.TrimSpace(id)
		label = strings.TrimSpace(label)
		if !hasTab {
			if !modelPattern.MatchString(id) {
				continue
			}
			label = ""
		} else if !modelPattern.MatchString(id) {
			continue
		}
		if seen[id] {
			continue
		}
		seen[id] = true
		models = append(models, connector.ToolModel{
			ID:    id,
			Label: cut(label, 120),
		})
		if len(models) >= maxToolModels {
			break
		}
	}
	return models
}

// ghAccountPattern finds the account `gh auth status` names.
var ghAccountPattern = regexp.MustCompile(`account (\S+)`)

// signInCommand is how the host's operator signs a tool in, as the jobs user.
func signInCommand(name, username string) string {
	return signInCommandFor(name, username, true)
}

// signInCommandFor formats a tool's sign-in command, omitting `sudo -iu <user>`
// for agent CLIs when Bay runs as the user itself (`!switchUser`, e.g. macOS
// where `sudo -iu` cannot reach the user's Keychain).
func signInCommandFor(name, username string, switchUser bool) string {
	switch name {
	case "antigravity":
		if !switchUser {
			return "agy acp --login"
		}
		return "sudo -iu " + username + " agy acp --login"
	case "claude":
		if !switchUser {
			return "claude auth login"
		}
		return "sudo -iu " + username + " claude auth login"
	case "gh":
		return "sudo -iu " + username + " gh auth login"
	case "cf":
		return "sudo -iu " + username + " cf auth login --no-browser"
	}
	return "sudo -iu " + username + " " + name
}

// loreSignedInWarning is what a signed-in lore CLI on the jobs user says.
func loreSignedInWarning(account, username string) string {
	who := ""
	if account != "" {
		who = " as " + account
	}
	return fmt.Sprintf("the jobs user's lore CLI is signed in%s: a job would reach past its key's pins (sudo -iu %s lore logout)", who, username)
}

/*
requireSignedIn fails a job at once, before any git and before its agent
starts, when a tool it needs says it is signed out:
  - the agent CLI itself when the job runs on the host's own login
    (`spec.AgentAccount == nil`, #Q4877);
  - gh for a job that asks GitHub about a pull request (checkPullRequest) and
    carries no GitHub token.

git uses the jobs user's own credentials (#Q4644), and a job with an agent
account signs the CLI in with that account (#Q4639). It reads a fresh probe,
never the inventory's ten-minute cache. A tool the job does not need never
fails it, and an unknown sign-in lets it run.
*/
func (r *processRunner) requireSignedIn(ctx context.Context, u *user.User, spec jobSpec) error {
	if spec.Kind != jobKindAgent {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if spec.AgentAccount == nil {
		if adapter, err := adapterFor(spec.Agent); err == nil {
			if _, err := r.lookPath(u.HomeDir, adapter.Binary); err == nil {
				if p := r.probeTool(ctx, u, adapter.Name); p.SignedIn != nil && !*p.SignedIn {
					return fmt.Errorf("the jobs user's %s CLI is signed out: %s", adapter.Name, signInCommandFor(adapter.Name, u.Username, r.switchUser))
				}
			}
		}
	}
	var needs []string
	// A job that carries its GitHub token needs no gh login (#Q4361).
	if src := spec.Source; src != nil && spec.GitHub == nil && pullRefPattern.MatchString(src.Ref) &&
		(src.Trust != "" || (src.Mode == sourceWrite && src.Branch == "")) {
		needs = append(needs, "gh")
	}
	for _, name := range needs {
		if _, err := r.lookPath(u.HomeDir, name); err != nil {
			continue
		}
		if p := r.probeTool(ctx, u, name); p.SignedIn != nil && !*p.SignedIn {
			return fmt.Errorf("the jobs user's %s CLI is signed out: %s", name, signInCommandFor(name, u.Username, r.switchUser))
		}
	}
	return nil
}
