package main

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
)

/*
The host's Claude settings must not win over the job's agent account (#Q4639).

Claude Code picks one credential when several are present, in this order
(its authentication docs, "Authentication precedence"):

 1. a cloud provider, when CLAUDE_CODE_USE_BEDROCK, CLAUDE_CODE_USE_VERTEX or
    CLAUDE_CODE_USE_FOUNDRY is set;
 2. ANTHROPIC_AUTH_TOKEN;
 3. ANTHROPIC_API_KEY (always used in `-p` mode, with no approval);
 4. an apiKeyHelper script;
 5. CLAUDE_CODE_OAUTH_TOKEN;
 6. the /login credentials.

A job's environment is closed (jobEnv), so none of these reaches it from Bay.
But Claude Code also reads an `env` block and an `apiKeyHelper` from its
settings files: the jobs user's `~/.claude/settings.json` and the machine's
managed settings. A credential set there that ranks above the account's would
silently run the job on the host's sign-in, so the job fails at start and
says which setting to remove. The rest of the settings (model, permissions)
stays the host owner's. A project's own `.claude/settings.json` is the
project's, trusted like its prompts, and not read here.
*/

// claudeCredentialRank is each credential's place in Claude Code's order:
// the lower one wins.
var claudeCredentialRank = map[string]int{
	"CLAUDE_CODE_USE_BEDROCK": 1,
	"CLAUDE_CODE_USE_VERTEX":  1,
	"CLAUDE_CODE_USE_FOUNDRY": 1,
	"ANTHROPIC_AUTH_TOKEN":    2,
	"ANTHROPIC_API_KEY":       3,
	"apiKeyHelper":            4,
	"CLAUDE_CODE_OAUTH_TOKEN": 5,
}

// claudeManagedSettings is the machine-wide settings file Claude Code reads
// on this system.
func claudeManagedSettings() string {
	if runtime.GOOS == "darwin" {
		return "/Library/Application Support/ClaudeCode/managed-settings.json"
	}
	return "/etc/claude-code/managed-settings.json"
}

// claudeSettingsFiles is every settings file of the jobs user's Claude Code
// that can set a credential.
func claudeSettingsFiles(home string) []string {
	return []string{filepath.Join(home, ".claude", "settings.json"), claudeManagedSettings()}
}

/*
claudeSettingsOverride answers why the host's Claude settings would win over
an account given as accountEnv, or "" when nothing there does. A file that is
absent sets nothing; one that does not parse fails the job too, saying so,
since what it holds cannot be checked.
*/
func claudeSettingsOverride(files []string, accountEnv string) string {
	rank, ok := claudeCredentialRank[accountEnv]
	if !ok {
		return ""
	}
	for _, file := range files {
		raw, err := os.ReadFile(file)
		if err != nil {
			continue
		}
		var settings struct {
			Env          map[string]any `json:"env"`
			APIKeyHelper any            `json:"apiKeyHelper"`
		}
		if err := json.Unmarshal(raw, &settings); err != nil {
			return fmt.Sprintf("%s does not parse (%v): fix it, so nothing in it can sign Claude Code in instead of the job's agent account", file, err)
		}
		var found []string
		for name, value := range settings.Env {
			// The same variable as the account's counts too: a settings
			// `env` is applied over the process's own, so it would replace
			// the account's value.
			if r, ok := claudeCredentialRank[name]; ok && r <= rank && settingSet(value) {
				found = append(found, "env."+name)
			}
		}
		if settingSet(settings.APIKeyHelper) && claudeCredentialRank["apiKeyHelper"] < rank {
			found = append(found, "apiKeyHelper")
		}
		if len(found) > 0 {
			sort.Strings(found)
			return fmt.Sprintf("%s sets %s, which Claude Code would use instead of the job's agent account (%s): remove it from that file", file, strings.Join(found, ", "), accountEnv)
		}
	}
	return ""
}

// settingSet is whether a settings value turns its variable on: anything
// but empty, "0" or "false".
func settingSet(value any) bool {
	switch v := value.(type) {
	case nil:
		return false
	case bool:
		return v
	case string:
		s := strings.ToLower(strings.TrimSpace(v))
		return s != "" && s != "0" && s != "false"
	}
	return true
}
