package main

import (
	"os"
	"path/filepath"
	"testing"
)

/*
The job spec Lore sends, pinned from both sides (#Q4639): the same file is
`lore/packages/@lore/ship/test/fixtures/bay/wire-v1/job-spec.json`, which
Lore's suite checks against the spec it builds.
*/
func TestJobSpecFixture(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("..", "..", "internal", "connector", "testdata", "wire-v1", "job-spec.json"))
	if err != nil {
		t.Fatal(err)
	}
	spec, err := parseJobSpec(raw, "https://lore.example.com")
	if err != nil {
		t.Fatalf("the fixture is refused: %v", err)
	}
	if spec.AgentAccount == nil || spec.AgentAccount.Env != "CLAUDE_CODE_OAUTH_TOKEN" || spec.AgentAccount.Value == "" {
		t.Fatalf("agentAccount decoded as %+v", spec.AgentAccount)
	}
	if spec.Source.mode() != sourceWrite || spec.Lane != jobLaneWrite || spec.Model != "opus" {
		t.Fatalf("spec decoded as %+v", spec)
	}
}
