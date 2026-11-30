package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Review of #E187: the account's own variable set in the host's settings
// replaces it, and a file that does not parse cannot be trusted either.
func TestClaudeSettingsOverride(t *testing.T) {
	file := filepath.Join(t.TempDir(), "settings.json")
	write := func(body string) {
		if err := os.WriteFile(file, []byte(body), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write(`{"env":{"CLAUDE_CODE_OAUTH_TOKEN":"sk-host"}}`)
	if why := claudeSettingsOverride([]string{file}, "CLAUDE_CODE_OAUTH_TOKEN"); !strings.Contains(why, "env.CLAUDE_CODE_OAUTH_TOKEN") {
		t.Fatalf("the same variable in settings passed: %q", why)
	}
	write(`{"model":"opus","env":{"DISABLE_TELEMETRY":"1"}}`)
	if why := claudeSettingsOverride([]string{file}, "CLAUDE_CODE_OAUTH_TOKEN"); why != "" {
		t.Fatalf("a harmless settings file failed the job: %q", why)
	}
	write(`{"apiKeyHelper": 42,`)
	if why := claudeSettingsOverride([]string{file}, "ANTHROPIC_API_KEY"); !strings.Contains(why, "does not parse") {
		t.Fatalf("a broken settings file passed: %q", why)
	}
	if why := claudeSettingsOverride([]string{filepath.Join(t.TempDir(), "absent.json")}, "ANTHROPIC_API_KEY"); why != "" {
		t.Fatalf("an absent file failed the job: %q", why)
	}
}

func TestCleanJobPathSkipsRelativeEntries(t *testing.T) {
	got, err := cleanJobPath(".:~/bin:/opt/homebrew/bin::/usr/bin:/opt/homebrew/bin")
	if err != nil || got != "/opt/homebrew/bin:/usr/bin" {
		t.Fatalf("got %q, %v", got, err)
	}
	if _, err := cleanJobPath(".:~/bin"); err == nil {
		t.Fatal("a PATH with no absolute directory was taken")
	}
}
