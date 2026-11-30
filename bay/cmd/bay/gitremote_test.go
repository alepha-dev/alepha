package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

/*
Any git remote (#Q4644): a project whose repository is a non-GitHub SSH
remote runs a write job with the jobs user's own credentials, and no gh on
the host. The remote is `git@git.example.test:<path>`; a stub `ssh` on the
jobs user's PATH plays the server by running the git command it is asked to
run against the local path, as sshd would, so git's real SSH transport is
exercised end to end without a network.
*/
func TestJobOnANonGitHubRemote(t *testing.T) {
	origin := originRepo(t)
	// A bare copy is what a server holds, and what a push may update.
	bare := filepath.Join(t.TempDir(), "app.git")
	gitT(t, filepath.Dir(bare), "clone", "--quiet", "--bare", origin, bare)
	w := newJobWorld(t)
	// No gh at all on this host.
	_ = os.Remove(filepath.Join(w.bin, "gh"))
	w.stub(t, "ssh", `#!/bin/sh
# The last argument is the command git asks the server to run.
for last; do :; done
printf '%s\n' "$*" >> "`+w.bin+`/ssh.calls"
exec sh -c "$last"
`)
	w.stub(t, "claude", `#!/bin/sh
git config user.email agent@example.test
git config user.name agent
echo change > change.txt
git add change.txt
git commit --quiet -m "the agent's change"
git push --quiet origin HEAD
`)
	repository := "git@git.example.test:" + bare
	last := w.run("job-ssh", w.agentSpec(map[string]any{"workspace": "q1",
		"source": map[string]any{"mode": "write", "repository": repository, "branch": "lore/q1"}})).last()
	if last.Status != "done" {
		t.Fatalf("ack = %+v\n%s", last, w.frames.textOf("job-ssh", "stderr"))
	}
	calls, _ := os.ReadFile(filepath.Join(w.bin, "ssh.calls"))
	if !strings.Contains(string(calls), "git@git.example.test") {
		t.Fatalf("git did not go through ssh: %q", calls)
	}
	if got := gitT(t, bare, "log", "-1", "--format=%s", "lore/q1"); got != "the agent's change" {
		t.Fatalf("the remote's lore/q1 is at %q", got)
	}
}
