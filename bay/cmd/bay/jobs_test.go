package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

// frameRecorder stands in for the socket: it keeps every log frame, and can
// be told to refuse them, as a dropped connection does.
type frameRecorder struct {
	mu     sync.Mutex
	frames []connector.LogFrame
	down   bool
}

func (r *frameRecorder) send(frame any) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.down {
		return connector.ErrNotConnected
	}
	if f, ok := frame.(connector.LogFrame); ok {
		r.frames = append(r.frames, f)
	}
	return nil
}

// text is what Lore would hold for a stream: each frame's bytes past what it
// already has, by offset, as the Lore side keeps them.
func (r *frameRecorder) text(stream string) string {
	return r.textOf("", stream)
}

// textOf is text for one job's frames; an empty id reads every job's, which
// is right while a test runs one job.
func (r *frameRecorder) textOf(id, stream string) string {
	r.mu.Lock()
	defer r.mu.Unlock()
	var held []byte
	for _, f := range r.frames {
		if f.Stream != stream || (id != "" && f.ID != id) {
			continue
		}
		end := f.Offset + int64(len(f.Data))
		if end > int64(len(held)) && f.Offset <= int64(len(held)) {
			held = append(held, f.Data[int64(len(held))-f.Offset:]...)
		}
	}
	return string(held)
}

// jobWorld is a machine set up to run jobs: a fake sink serving one spec, a
// stub claude on the jobs user's PATH, and the test's own user as the jobs
// user (a test cannot switch users).
type jobWorld struct {
	// settings is the jobs user's Claude settings file, absent until a test
	// writes it.
	settings string
	f        *deployFixture
	acts     *actions
	frames   *frameRecorder
	sink     *httptest.Server
	bin      string
	work     string
	specs    sync.Map
}

func newJobWorld(t *testing.T) *jobWorld {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("jobs run on unix hosts")
	}
	w := &jobWorld{f: newDeployFixture(t), frames: &frameRecorder{}, bin: t.TempDir(), work: t.TempDir()}
	// Read trees are not writable (#Q4246): made writable again before the
	// temporary directory is removed.
	t.Cleanup(func() { _ = exec.Command("chmod", "-R", "u+w", w.work).Run() })
	w.sink = httptest.NewServer(http.HandlerFunc(func(rw http.ResponseWriter, r *http.Request) {
		id := strings.TrimSuffix(strings.TrimPrefix(r.URL.Path, "/estates/commands/"), "/job")
		spec, ok := w.specs.Load(id)
		if !ok || !strings.HasSuffix(r.URL.Path, "/job") || r.Header.Get("Authorization") != "Bearer est_test_secret" {
			rw.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = rw.Write(spec.([]byte))
	}))
	t.Cleanup(w.sink.Close)
	if err := connector.NewStore(w.f.root).Set(connector.Config{Sink: w.sink.URL, Secret: "est_test_secret"}); err != nil {
		t.Fatal(err)
	}
	me, err := user.Current()
	if err != nil {
		t.Fatal(err)
	}
	if err := saveJobsConfig(w.f.root, jobsConfig{User: me.Username}); err != nil {
		t.Fatal(err)
	}
	w.acts = newActions(w.f.server)
	w.acts.Welcome(connector.Welcome{JobsAllowed: true})
	w.acts.sendFrame = w.frames.send
	w.acts.generation = func() uint64 { return 1 }
	r := w.acts.jobs.runner
	r.jobsBase = w.work
	r.pathDirs = func(string) []string { return []string{w.bin, "/usr/bin", "/bin"} }
	r.killGrace = time.Second
	r.waitDelay = time.Second
	// The host's Claude settings are the test's own, never the machine's.
	w.settings = filepath.Join(t.TempDir(), "settings.json")
	r.settingsFiles = func(string) []string { return []string{w.settings} }
	jobSecond = 50 * time.Millisecond
	t.Cleanup(func() { jobSecond = time.Second })
	// A gh signed in, whatever the machine has: a CI runner's own gh is
	// installed and signed out, and a job with code would fail on it
	// (#Q4256). A test about gh writes its own.
	w.stub(t, "gh", "#!/bin/sh\n[ \"$1\" = --version ] && echo 'gh version 2.40.1'\nexit 0\n")
	return w
}

// stub writes an executable script onto the jobs user's PATH.
func (w *jobWorld) stub(t *testing.T, name, script string) {
	t.Helper()
	if err := os.WriteFile(filepath.Join(w.bin, name), []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
}

func (w *jobWorld) agentSpec(overrides map[string]any) []byte {
	spec := map[string]any{
		"kind":           "agent",
		"agent":          "claude",
		"project":        "acme",
		"workspace":      "triage",
		"key":            "lore_job_0123456789abcdef",
		"mcpUrl":         w.sink.URL + "/mcp",
		"prompt":         "Triage the inbox.",
		"timeoutSeconds": 60,
	}
	for k, v := range overrides {
		if v == nil {
			delete(spec, k)
		} else {
			spec[k] = v
		}
	}
	raw, _ := json.Marshal(spec)
	return raw
}

func (w *jobWorld) checkSpec(overrides map[string]any) []byte {
	spec := map[string]any{"kind": "check", "agent": "claude", "timeoutSeconds": 60}
	for k, v := range overrides {
		spec[k] = v
	}
	raw, _ := json.Marshal(spec)
	return raw
}

func (w *jobWorld) run(id string, spec []byte) *ackRecorder {
	w.specs.Store(id, spec)
	rec := &ackRecorder{}
	w.acts.Command(context.Background(), connector.Command{ID: id, Kind: "job-run"}, rec.send)
	return rec
}

func TestJobRun(t *testing.T) {
	t.Run("runs claude in its workspace, streams its output, acks done and keeps the workspace", func(t *testing.T) {
		w := newJobWorld(t)
		// The cwd and args are recorded through files the stub can reach.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
printf '%s\n' "$@" > "`+w.bin+`/claude.args"
pwd > "`+w.bin+`/claude.cwd"
printf '%s' "$LORE_JOB_KEY" > "`+w.bin+`/claude.key"
head -n 1 > "`+w.bin+`/claude.stdin"
echo '{"type":"system","subtype":"init"}'
echo '{"type":"result","total_cost_usd":0.01}'
echo 'a warning' >&2
touch cloned-here
`)
		rec := w.run("job-1", w.agentSpec(nil))

		last := rec.last()
		if last.Status != "done" || last.ExitCode == nil || *last.ExitCode != 0 {
			t.Fatalf("ack = %+v, want done with exit 0", last)
		}
		if got := w.frames.text("stdout"); got != "{\"type\":\"system\",\"subtype\":\"init\"}\n{\"type\":\"result\",\"total_cost_usd\":0.01}\n" {
			t.Fatalf("stdout reached Lore as %q", got)
		}
		stderr := w.frames.text("stderr")
		if !strings.Contains(stderr, "a warning") {
			t.Fatalf("stderr reached Lore as %q", stderr)
		}
		// Each step of the run is a timestamped line of the log.
		for _, step := range []string{"workspace acme/triage ready", "agent claude started", "agent exited with status 0"} {
			if !strings.Contains(stderr, step) {
				t.Fatalf("the log lacks the step %q: %q", step, stderr)
			}
		}
		args, _ := os.ReadFile(filepath.Join(w.bin, "claude.args"))
		// The key is in the environment, the MCP config names its variable.
		mcp := `{"mcpServers":{"lore":{"headers":{"Authorization":"Bearer ${LORE_JOB_KEY}"},"type":"http","url":"` + w.sink.URL + `/mcp"}}}`
		// The prompt is never on the command line: it is the first user
		// message on stdin (#Q4456).
		want := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
			"--replay-user-messages", "--permission-mode", "bypassPermissions", "--mcp-config", mcp, "--strict-mcp-config"}
		if got := strings.Split(strings.TrimSuffix(string(args), "\n"), "\n"); !equalStrings(got, want) {
			t.Fatalf("claude ran as %q\nwant        %q", got, want)
		}
		if stdin, _ := os.ReadFile(filepath.Join(w.bin, "claude.stdin")); string(stdin) != `{"message":{"content":"Triage the inbox.","role":"user"},"type":"user"}`+"\n" {
			t.Fatalf("claude read %q on stdin", stdin)
		}
		if key, _ := os.ReadFile(filepath.Join(w.bin, "claude.key")); string(key) != "lore_job_0123456789abcdef" {
			t.Fatalf("the job key reached claude's environment as %q", key)
		}
		if strings.Contains(string(args), "lore_job_0123456789abcdef") {
			t.Fatal("the job key is on the command line")
		}
		cwd, _ := os.ReadFile(filepath.Join(w.bin, "claude.cwd"))
		work, _ := filepath.EvalSymlinks(w.work)
		if got := strings.TrimSpace(string(cwd)); got != filepath.Join(work, "acme", "triage") {
			t.Fatalf("claude ran in %q, want the workspace", got)
		}
		// Bay does no git, and writes nothing beside the workspace.
		entries, _ := os.ReadDir(filepath.Join(w.work, "acme", "triage"))
		if len(entries) != 1 || entries[0].Name() != "cloned-here" {
			t.Fatalf("the workspace holds %v, want only what the agent left", entries)
		}
		if _, err := os.Stat(jobLogDir(w.f.root, "job-1")); !os.IsNotExist(err) {
			t.Fatal("a spool that reached Lore whole was kept")
		}

		// The next run of the workspace finds it as the last one left it.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\ntest -f cloned-here\n")
		if last := w.run("job-2", w.agentSpec(nil)).last(); last.Status != "done" {
			t.Fatalf("the second run did not find the workspace: %+v", last)
		}
	})

	t.Run("a check asks the agent its version, then its fixed question, with nothing in reach", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
if [ "$1" = "--version" ]; then echo "2.1.7 (Claude Code)"; exit 0; fi
printf '%s\n' "$@" > "`+w.bin+`/claude.args"
printf '%s' "$LORE_JOB_KEY" > "`+w.bin+`/claude.key"
echo 'OK'
`)
		rec := w.run("check-1", w.checkSpec(nil))
		if rec.last().Status != "done" {
			t.Fatalf("ack = %+v", rec.last())
		}
		args, _ := os.ReadFile(filepath.Join(w.bin, "claude.args"))
		if got := strings.Fields(string(args)); !equalStrings(got, []string{"-p", "reply", "OK", "--output-format", "stream-json", "--verbose", "--permission-mode", "bypassPermissions"}) {
			t.Fatalf("a check ran claude as %q", got)
		}
		if key, _ := os.ReadFile(filepath.Join(w.bin, "claude.key")); len(key) != 0 {
			t.Fatal("a check was handed a key")
		}
		if !strings.Contains(w.frames.text("stderr"), "claude 2.1.7") {
			t.Fatalf("the check's log does not say the version: %q", w.frames.text("stderr"))
		}
		if entries, _ := os.ReadDir(w.work); len(entries) != 0 {
			t.Fatalf("a check made a workspace: %v", entries)
		}
	})

	t.Run("a check fails when the agent's version command does", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nexit 2\n")
		last := w.run("check-broken", w.checkSpec(nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "claude --version exited with status 2") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("the run's model reaches the agent, and none leaves the CLI's own default", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
if [ "$1" = "--version" ]; then echo "2.1.7"; exit 0; fi
printf '%s\n' "$@" > "`+w.bin+`/claude.args"
`)
		if rec := w.run("check-model", w.checkSpec(map[string]any{"model": "claude-opus-5-5"})); rec.last().Status != "done" {
			t.Fatalf("ack = %+v", rec.last())
		}
		args, _ := os.ReadFile(filepath.Join(w.bin, "claude.args"))
		if !strings.Contains(string(args), "--model\nclaude-opus-5-5\n") {
			t.Fatalf("a check ran claude as %q", args)
		}
		if rec := w.run("job-model", w.agentSpec(map[string]any{"model": "sonnet"})); rec.last().Status != "done" {
			t.Fatalf("ack = %+v", rec.last())
		}
		args, _ = os.ReadFile(filepath.Join(w.bin, "claude.args"))
		if !strings.Contains(string(args), "--model\nsonnet\n") {
			t.Fatalf("an agent job ran claude as %q", args)
		}
		if rec := w.run("job-default", w.agentSpec(nil)); rec.last().Status != "done" {
			t.Fatalf("ack = %+v", rec.last())
		}
		args, _ = os.ReadFile(filepath.Join(w.bin, "claude.args"))
		if strings.Contains(string(args), "--model") {
			t.Fatalf("a run with no model named one: %q", args)
		}
	})

	t.Run("signs claude in with the agent account, in its environment only, and keeps it out of the log and the ack", func(t *testing.T) {
		w := newJobWorld(t)
		const token = "sk-ant-oat01-SECRETVALUE0123456789abcdefXYZ"
		// The stub prints its whole environment, as an agent's `env` would,
		// the token split across two writes on stdout, and inside its reply.
		w.stub(t, "claude", `#!/bin/sh
printf '%s\n' "$@" > "`+w.bin+`/claude.args"
printf '%s' "$CLAUDE_CODE_OAUTH_TOKEN" > "`+w.bin+`/claude.token"
env
printf 'sk-ant-oat01-SECRET'
sleep 0.2
printf 'VALUE0123456789abcdefXYZ tail\n'
env >&2
printf '{"type":"result","is_error":false,"result":"done with %s"}\n' "$CLAUDE_CODE_OAUTH_TOKEN"
`)
		rec := w.run("job-account", w.agentSpec(map[string]any{
			"agentAccount": map[string]any{"env": "CLAUDE_CODE_OAUTH_TOKEN", "value": token}}))
		last := rec.last()
		if last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		if got, _ := os.ReadFile(filepath.Join(w.bin, "claude.token")); string(got) != token {
			t.Fatalf("the agent's environment held %q", got)
		}
		if args, _ := os.ReadFile(filepath.Join(w.bin, "claude.args")); strings.Contains(string(args), token) {
			t.Fatalf("the token is on the command line: %q", args)
		}
		stdout, stderr := w.frames.text("stdout"), w.frames.text("stderr")
		for name, text := range map[string]string{"stdout": stdout, "stderr": stderr, "result": last.Result, "reason": last.Reason} {
			if strings.Contains(text, "SECRETVALUE") || strings.Contains(text, token) {
				t.Fatalf("the token reached Lore in %s: %q", name, text)
			}
		}
		if !strings.Contains(stdout, "CLAUDE_CODE_OAUTH_TOKEN=[redacted]") || !strings.Contains(stdout, "[redacted] tail") {
			t.Fatalf("stdout reached Lore as %q", stdout)
		}
		if last.Result != "done with [redacted]" {
			t.Fatalf("the reply = %q", last.Result)
		}
	})

	t.Run("a credential in the host's Claude settings that would win over the account fails the job at start", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\ntouch \""+w.bin+"/claude.ran\"\n")
		if err := os.WriteFile(w.settings, []byte(`{"model":"opus","env":{"ANTHROPIC_API_KEY":"sk-host"},"apiKeyHelper":"/bin/key"}`), 0o600); err != nil {
			t.Fatal(err)
		}
		last := w.run("job-override", w.agentSpec(map[string]any{
			"agentAccount": map[string]any{"env": "CLAUDE_CODE_OAUTH_TOKEN", "value": "sk-ant-oat01-0123456789abcdef"}})).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "apiKeyHelper, env.ANTHROPIC_API_KEY") || !strings.Contains(last.Reason, w.settings) {
			t.Fatalf("ack = %+v", last)
		}
		if _, err := os.Stat(filepath.Join(w.bin, "claude.ran")); err == nil {
			t.Fatal("the agent ran")
		}
		// An API key account outranks the helper: only a token, a cloud
		// provider or the same variable in settings would win over it.
		if err := os.WriteFile(w.settings, []byte(`{"model":"opus","apiKeyHelper":"/bin/key"}`), 0o600); err != nil {
			t.Fatal(err)
		}
		if last := w.run("job-apikey", w.agentSpec(map[string]any{
			"agentAccount": map[string]any{"env": "ANTHROPIC_API_KEY", "value": "sk-ant-api03-0123456789abcdef"}})).last(); last.Status != "done" {
			t.Fatalf("an API key account under a host apiKeyHelper = %+v", last)
		}
	})

	t.Run("an agent account the adapter does not read is refused", func(t *testing.T) {
		w := newJobWorld(t)
		for name, account := range map[string]map[string]any{
			"another variable": {"env": "PATH", "value": "sk-ant-oat01-0123456789abcdef"},
			"a short value":    {"env": "ANTHROPIC_API_KEY", "value": "short"},
			"a line break":     {"env": "ANTHROPIC_API_KEY", "value": "sk-ant-api03-0123\n456789abcdef"},
		} {
			last := w.run("job-bad-"+strings.ReplaceAll(name, " ", "-"), w.agentSpec(map[string]any{"agentAccount": account})).last()
			if last.Status != "failed" || last.Step != "validating" {
				t.Fatalf("%s: ack = %+v", name, last)
			}
		}
	})

	t.Run("an agent this bay has no adapter for is refused with the ones it has", func(t *testing.T) {
		w := newJobWorld(t)
		last := w.run("job-codex", w.agentSpec(map[string]any{"agent": "codex"})).last()
		if last.Status != "failed" || last.Step != "validating" || !strings.Contains(last.Reason, "this bay runs antigravity, claude, copilot") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("an agent missing from the jobs user's PATH is a failed job that says so", func(t *testing.T) {
		w := newJobWorld(t)
		last := w.run("job-noclaude", w.agentSpec(nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "the agent CLI claude is not installed") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("a non-zero exit is a failed ack with its code and stderr's tail", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\necho 'Invalid API key' >&2\nexit 3\n")
		last := w.run("job-fail", w.agentSpec(nil)).last()
		if last.Status != "failed" || last.ExitCode == nil || *last.ExitCode != 3 || !strings.Contains(last.Reason, "Invalid API key") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("a timeout kills the process group and acks timed_out", func(t *testing.T) {
		w := newJobWorld(t)
		// A child that would outlive its parent if only the parent were killed.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nsleep 30 &\necho started\nwait\n")
		start := time.Now()
		last := w.run("job-slow", w.agentSpec(map[string]any{"timeoutSeconds": 20})).last()
		if last.Status != connector.AckTimedOut || last.ExitCode != nil {
			t.Fatalf("ack = %+v, want timed_out", last)
		}
		if time.Since(start) > 10*time.Second {
			t.Fatal("the timeout did not kill the sleeping child")
		}
		if !strings.Contains(w.frames.text("stderr"), "timeout") {
			t.Fatalf("the log does not say why: %q", w.frames.text("stderr"))
		}
	})

	t.Run("a timeout returns even when a descendant outside the process group holds stdout", func(t *testing.T) {
		// #Q4718: a grandchild that left the group (setsid) survives the kill
		// and keeps the pipes open, and Wait used to wait for it forever.
		setsid, err := exec.LookPath("setsid")
		if err != nil {
			t.Skip("no setsid on this machine")
		}
		w := newJobWorld(t)
		pidFile := filepath.Join(w.bin, "escaped.pid")
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\n"+setsid+" sleep 60 &\necho $! > "+pidFile+"\necho started\nsleep 60\n")
		t.Cleanup(func() {
			if raw, err := os.ReadFile(pidFile); err == nil {
				_ = exec.Command("kill", "-9", strings.TrimSpace(string(raw))).Run()
			}
		})
		start := time.Now()
		last := w.run("job-escaped", w.agentSpec(map[string]any{"timeoutSeconds": 40})).last()
		if last.Status != connector.AckTimedOut || last.ExitCode != nil {
			t.Fatalf("ack = %+v, want timed_out", last)
		}
		// 40 s of the spec is 2 s here; the escaped sleeper holds 60 s.
		if took := time.Since(start); took > 15*time.Second {
			t.Fatalf("the job returned after %s: the escaped descendant held it", took)
		}
		if !strings.Contains(last.Reason, "its 40 s timeout") {
			t.Fatalf("the reason does not name the job's own timeout: %q", last.Reason)
		}
		if !strings.Contains(w.frames.text("stdout"), "started") {
			t.Fatalf("the output before the kill was lost: %q", w.frames.text("stdout"))
		}
	})

	t.Run("an agent job whose agent exits while a detached descendant holds stdout ends with the agent", func(t *testing.T) {
		setsid, err := exec.LookPath("setsid")
		if err != nil {
			t.Skip("no setsid on this machine")
		}
		w := newJobWorld(t)
		pidFile := filepath.Join(w.bin, "daemon.pid")
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\n"+setsid+" sleep 60 &\necho $! > "+pidFile+"\necho '{\"type\":\"result\",\"is_error\":false,\"result\":\"OK\"}'\n")
		t.Cleanup(func() {
			if raw, err := os.ReadFile(pidFile); err == nil {
				_ = exec.Command("kill", "-9", strings.TrimSpace(string(raw))).Run()
			}
		})
		start := time.Now()
		last := w.run("job-daemon", w.agentSpec(map[string]any{"timeoutSeconds": 3600})).last()
		if last.Status != "done" || last.Result != "OK" {
			t.Fatalf("ack = %+v, want done", last)
		}
		if took := time.Since(start); took > 15*time.Second {
			t.Fatalf("the job returned after %s: the daemon held it", took)
		}
	})

	t.Run("a job-cancel kills it and the run acks cancelled", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nsleep 30 &\nwait\n")
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-long", w.agentSpec(map[string]any{"timeoutSeconds": 3600})) }()
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "job-long" })
		time.Sleep(200 * time.Millisecond)

		cancel := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "cancel-1", Kind: "job-cancel", JobCommandID: "job-long"}, cancel.send)
		if cancel.last().Status != "done" {
			t.Fatalf("cancel ack = %+v", cancel.last())
		}
		select {
		case rec := <-done:
			if rec.last().Status != connector.AckCancelled {
				t.Fatalf("run ack = %+v, want cancelled", rec.last())
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the cancelled job did not end")
		}
	})
}

// A member's message to a running job (#Q4456).
func TestJobMessage(t *testing.T) {
	t.Run("a job-message reaches a running claude, and its input closes once a turn ends with no task left", func(t *testing.T) {
		w := newJobWorld(t)
		// The first turn leaves a background task running, so the input
		// stays open; the poke's turn ends with none, so Bay closes it and
		// the loop reads its end.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
n=0
while IFS= read -r line; do
  n=$((n+1))
  printf '%s\n' "$line" >> "`+w.bin+`/claude.stdin"
  if [ $n = 1 ]; then
    echo '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"t1"}]}'
  else
    echo '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
  fi
  echo '{"type":"result","is_error":false,"result":"turn '$n'"}'
done
echo '{"type":"system","subtype":"input-closed"}'
`)
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-poke", w.agentSpec(map[string]any{"timeoutSeconds": 3600})) }()
		waitFor(t, func() bool {
			raw, _ := os.ReadFile(filepath.Join(w.bin, "claude.stdin"))
			return strings.Contains(string(raw), "Triage the inbox.")
		})

		poke := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-1", Kind: "job-message", JobCommandID: "job-poke", Message: "Wake up."}, poke.send)
		if last := poke.last(); last.Status != "done" {
			t.Fatalf("poke ack = %+v", last)
		}
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" || last.Result != "turn 2" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the poked job did not end once its input closed")
		}
		stdin, _ := os.ReadFile(filepath.Join(w.bin, "claude.stdin"))
		if !strings.Contains(string(stdin), `"content":"Wake up."`) {
			t.Fatalf("claude read %q", stdin)
		}
		if !strings.Contains(w.frames.text("stdout"), "input-closed") {
			t.Fatal("the agent never read the end of its input")
		}

		late := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-2", Kind: "job-message", JobCommandID: "job-poke", Message: "Still there?"}, late.send)
		if last := late.last(); last.Status != "failed" || !strings.Contains(last.Reason, "no such job runs") {
			t.Fatalf("a message to an ended job = %+v", last)
		}
	})

	t.Run("a job nobody pokes ends after its first result, as with -p", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
while IFS= read -r line; do echo '{"type":"result","is_error":false,"result":"OK"}'; done
`)
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-alone", w.agentSpec(nil)) }()
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" || last.Result != "OK" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("an unpoked job kept waiting on its input")
		}
	})

	t.Run("a job whose last result came while a task ran ends once the task list empties, with no turn after", func(t *testing.T) {
		w := newJobWorld(t)
		// The task ends with no notification turn: no result follows the
		// empty list, and the input must close on the list alone.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
IFS= read -r line
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[{"task_id":"t1"}]}'
echo '{"type":"result","is_error":false,"result":"started"}'
sleep 0.2
echo '{"type":"system","subtype":"background_tasks_changed","tasks":[]}'
while IFS= read -r line; do :; done
`)
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-task", w.agentSpec(map[string]any{"timeoutSeconds": 3600})) }()
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the job kept waiting on its input after its tasks ended")
		}
	})

	t.Run("refused for a run that reads no message, and for a job this bay does not run", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\nsleep 30 &\nwait\n")
		done := make(chan *ackRecorder)
		go func() {
			// A JSON run reads no stdin: its answer is read when it ends.
			done <- w.run("job-json", w.agentSpec(map[string]any{"output": "json", "timeoutSeconds": 3600}))
		}()
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "job-json" })

		poke := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-g", Kind: "job-message", JobCommandID: "job-json", Message: "Wake up."}, poke.send)
		if last := poke.last(); last.Status != "failed" || !strings.Contains(last.Reason, "takes no messages") {
			t.Fatalf("a message to a JSON job = %+v", last)
		}
		unknown := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-x", Kind: "job-message", JobCommandID: "job-nope", Message: "Wake up."}, unknown.send)
		if last := unknown.last(); last.Status != "failed" || !strings.Contains(last.Reason, "no such job runs") {
			t.Fatalf("a message to an unknown job = %+v", last)
		}
		w.acts.Command(context.Background(), connector.Command{ID: "cancel-g", Kind: "job-cancel", JobCommandID: "job-json"}, (&ackRecorder{}).send)
		<-done
	})
}

func TestJobRunRefusals(t *testing.T) {
	t.Run("without jobsAllowed", func(t *testing.T) {
		w := newJobWorld(t)
		w.acts.Welcome(connector.Welcome{JobsAllowed: false, DeployAllowed: true})
		last := w.run("job-off", w.agentSpec(nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "does not run jobs") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("a bay running as a user runs its jobs as itself, with no jobs user (#Q4640)", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\nid -un > \""+w.bin+"/whoami\"\n")
		if err := saveJobsConfig(w.f.root, jobsConfig{}); err != nil {
			t.Fatal(err)
		}
		if last := w.run("job-self", w.agentSpec(nil)).last(); last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		me, _ := user.Current()
		if got, _ := os.ReadFile(filepath.Join(w.bin, "whoami")); strings.TrimSpace(string(got)) != me.Username {
			t.Fatalf("the job ran as %q", got)
		}
		inv, _ := w.acts.Inventory(context.Background())
		if inv.Jobs == nil || inv.Jobs.User != me.Username || !inv.Jobs.AsSelf {
			t.Fatalf("jobs block = %+v", inv.Jobs)
		}
	})

	t.Run("a bay running as a user refuses a jobs user other than itself", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\nexit 0\n")
		if err := saveJobsConfig(w.f.root, jobsConfig{User: "someone-else"}); err != nil {
			t.Fatal(err)
		}
		last := w.run("job-other", w.agentSpec(nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "cannot run a job as someone-else") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("a root bay without a jobs user refuses", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\nexit 0\n")
		if err := saveJobsConfig(w.f.root, jobsConfig{}); err != nil {
			t.Fatal(err)
		}
		w.acts.jobs.runner.switchUser = true
		last := w.run("job-nouser", w.agentSpec(nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "bay config jobs --user") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("reads the tools again when the recorded PATH changes, without waiting out the cache", func(t *testing.T) {
		w := newJobWorld(t)
		r := w.acts.jobs.runner
		r.pathDirs = r.configuredPath
		other := t.TempDir()
		if inv, _ := w.acts.Inventory(context.Background()); inv.Jobs == nil {
			t.Fatal("no jobs block")
		}
		if err := os.WriteFile(filepath.Join(other, "claude"), []byte("#!/bin/sh\necho '3.0.0 (Claude Code)'\n"), 0o755); err != nil {
			t.Fatal(err)
		}
		cfg, _ := loadJobsConfig(w.f.root)
		cfg.Path = other + ":/usr/bin:/bin"
		if err := saveJobsConfig(w.f.root, cfg); err != nil {
			t.Fatal(err)
		}
		inv, _ := w.acts.Inventory(context.Background())
		var claude connector.InventoryTool
		for _, tool := range inv.Jobs.Tools {
			if tool.Name == "claude" {
				claude = tool
			}
		}
		if claude.Name != "claude" || claude.Version != "3.0.0" {
			t.Fatalf("claude = %+v", claude)
		}
	})

	t.Run("runs with the recorded PATH first, then the agents' home bins, and the fixed list without one", func(t *testing.T) {
		w := newJobWorld(t)
		r := w.acts.jobs.runner
		r.pathDirs = r.configuredPath
		home := "/home/me"
		if got := strings.Join(r.configuredPath(home), ":"); !strings.HasSuffix(got, ":/usr/local/bin:/usr/bin:/bin") || !strings.HasPrefix(got, "/home/me/.local/bin") {
			t.Fatalf("the fixed PATH is %s", got)
		}
		cfg, _ := loadJobsConfig(w.f.root)
		cfg.Path = "/opt/homebrew/bin:/usr/bin"
		if err := saveJobsConfig(w.f.root, cfg); err != nil {
			t.Fatal(err)
		}
		got := r.configuredPath(home)
		if got[0] != "/opt/homebrew/bin" || got[1] != "/usr/bin" || got[2] != "/home/me/.local/bin" {
			t.Fatalf("the recorded PATH reads %v", got)
		}
	})

	t.Run("a second job while one runs, in a lane of one", func(t *testing.T) {
		w := newJobWorld(t)
		// Jobs with no source run in the read lane (#Q4525), 8 wide by default.
		cfg, _ := loadJobsConfig(w.f.root)
		cfg.MaxReadJobs = 1
		if err := saveJobsConfig(w.f.root, cfg); err != nil {
			t.Fatal(err)
		}
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nsleep 30 &\nwait\n")
		go w.run("job-a", w.agentSpec(map[string]any{"timeoutSeconds": 3600}))
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "job-a" })
		last := w.run("job-b", w.agentSpec(map[string]any{"workspace": "other"})).last()
		if last.Status != "failed" || last.Step != stepBusy || !strings.Contains(last.Reason, "its limit") {
			t.Fatalf("ack = %+v", last)
		}
		w.acts.jobs.stop("job-a")
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "" })
	})

	t.Run("a lane wider than one runs two jobs, never two in one workspace", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nsleep 30 &\nwait\n")
		go w.run("job-a", w.agentSpec(map[string]any{"timeoutSeconds": 3600}))
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "job-a" })
		waitFor(t, func() bool { return strings.Contains(w.frames.text("stderr"), "agent claude started") })
		last := w.run("job-same", w.agentSpec(nil)).last()
		if last.Status != "failed" || last.Step != stepBusy || !strings.Contains(last.Reason, "already runs in the workspace acme/triage") {
			t.Fatalf("ack = %+v", last)
		}
		go w.run("job-b", w.agentSpec(map[string]any{"workspace": "q12", "timeoutSeconds": 3600}))
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "job-a,job-b" })
		w.acts.jobs.stop("job-a")
		w.acts.jobs.stop("job-b")
		waitFor(t, func() bool { return w.acts.jobs.runningIDs() == "" })
	})

	t.Run("a job never waits for the machine mutex", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\necho ok\n")
		// A deploy holds the machine; the job runs all the same.
		w.acts.mu.Lock()
		defer w.acts.mu.Unlock()
		done := make(chan string)
		go func() { done <- w.run("job-free", w.agentSpec(nil)).last().Status }()
		select {
		case status := <-done:
			if status != "done" {
				t.Fatalf("status = %s", status)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the job waited for the deploy mutex")
		}
	})

	t.Run("a spec this bay does not accept runs nothing", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\ntouch \""+w.bin+"/ran\"\n")
		last := w.run("job-bad", w.agentSpec(map[string]any{"allowedTools": []string{"Bash"}})).last()
		if last.Status != "failed" || last.Step != "validating" {
			t.Fatalf("ack = %+v", last)
		}
		if _, err := os.Stat(filepath.Join(w.bin, "ran")); !os.IsNotExist(err) {
			t.Fatal("claude ran on a refused spec")
		}
	})
}

func TestJobsUser(t *testing.T) {
	cases := []struct {
		uid, self string
		ok        bool
	}{
		{"0", "0", false},       // root
		{"1001", "1001", false}, // bay's own user
		{"1001", "0", true},     // a dedicated user, bay as root
	}
	for _, c := range cases {
		self := 0
		if c.self == "1001" {
			self = 1001
		}
		err := checkJobsUser(&user.User{Uid: c.uid, Username: "u" + c.uid}, self)
		if (err == nil) != c.ok {
			t.Fatalf("uid %s as bay %s: err = %v", c.uid, c.self, err)
		}
	}
}

func TestModelPattern(t *testing.T) {
	for _, ok := range []string{"opus", "sonnet", "claude-opus-5-5", "claude-sonnet-5-5", "sonnet[1m]", "claude-haiku-4.5", "haiku"} {
		if !modelPattern.MatchString(ok) {
			t.Errorf("%q refused", ok)
		}
	}
	for _, bad := range []string{"", "-p", "--dangerously-skip-permissions", "Opus", "opus 5", "opus;rm", "opus\n"} {
		if modelPattern.MatchString(bad) {
			t.Errorf("%q accepted", bad)
		}
	}
}

func TestJobSpecValidation(t *testing.T) {
	sink := "https://lore.example.com"
	base := func() map[string]any {
		return map[string]any{
			"kind": "agent", "agent": "claude", "model": "opus",
			"project":        "acme",
			"workspace":      "q12",
			"key":            "lore_job_0123456789abcdef",
			"mcpUrl":         sink + "/mcp",
			"prompt":         "Work on it.",
			"timeoutSeconds": 3600,
		}
	}
	parse := func(m map[string]any) error {
		raw, _ := json.Marshal(m)
		_, err := parseJobSpec(raw, sink)
		return err
	}
	if err := parse(base()); err != nil {
		t.Fatalf("a valid spec was refused: %v", err)
	}
	refused := map[string]func(m map[string]any){
		"an unknown field":              func(m map[string]any) { m["shell"] = "rm -rf /" },
		"a repository to clone":         func(m map[string]any) { m["repository"] = map[string]any{"cloneUrl": sink + "/a.git", "ref": "main"} },
		"Claude's own vocabulary":       func(m map[string]any) { m["allowedTools"] = []string{"Read"} },
		"a turn budget":                 func(m map[string]any) { m["maxTurns"] = 30 },
		"a profile":                     func(m map[string]any) { m["profile"] = "push" },
		"an egress list":                func(m map[string]any) { m["egress"] = []string{"github.com"} },
		"an image":                      func(m map[string]any) { m["image"] = "sha256:00" },
		"no agent":                      func(m map[string]any) { delete(m, "agent") },
		"an unknown agent":              func(m map[string]any) { m["agent"] = "codex" },
		"a model that is a flag":        func(m map[string]any) { m["model"] = "--dangerously-skip-permissions" },
		"no workspace":                  func(m map[string]any) { delete(m, "workspace") },
		"no project":                    func(m map[string]any) { delete(m, "project") },
		"a workspace climbing":          func(m map[string]any) { m["workspace"] = "../etc" },
		"a dotted workspace":            func(m map[string]any) { m["workspace"] = ".ssh" },
		"a nested workspace":            func(m map[string]any) { m["workspace"] = "a/b" },
		"a workspace option":            func(m map[string]any) { m["workspace"] = "-rf" },
		"an uppercase project":          func(m map[string]any) { m["project"] = "Acme" },
		"an MCP URL off the sink":       func(m map[string]any) { m["mcpUrl"] = "https://evil.example/mcp" },
		"an unknown kind":               func(m map[string]any) { m["kind"] = "shell" },
		"no key":                        func(m map[string]any) { delete(m, "key") },
		"a timeout past twelve hours":   func(m map[string]any) { m["timeoutSeconds"] = 12*3600 + 1 },
		"an idle window under a minute": func(m map[string]any) { m["idleSeconds"] = 30 },
		"a prompt with a NUL":           func(m map[string]any) { m["prompt"] = "a\x00b" },
	}
	for name, mutate := range refused {
		m := base()
		mutate(m)
		if err := parse(m); err == nil {
			t.Errorf("%s was accepted", name)
		}
	}
	for name, account := range map[string]map[string]any{
		"a subscription token": {"env": "CLAUDE_CODE_OAUTH_TOKEN", "value": "sk-ant-oat01-0123456789abcdef"},
		"an API key":           {"env": "ANTHROPIC_API_KEY", "value": "sk-ant-api03-0123456789abcdef"},
	} {
		m := base()
		m["agentAccount"] = account
		if err := parse(m); err != nil {
			t.Errorf("%s was refused: %v", name, err)
		}
	}
	check := map[string]any{"kind": "check", "agent": "claude", "timeoutSeconds": 60}
	if err := parse(check); err != nil {
		t.Fatalf("a check was refused: %v", err)
	}
	check["prompt"] = "rm -rf ~"
	if err := parse(check); err == nil {
		t.Fatal("a check took a prompt of Lore's")
	}
	delete(check, "prompt")
	check["workspace"] = "triage"
	if err := parse(check); err == nil {
		t.Fatal("a check took a workspace")
	}
	delete(check, "workspace")
	check["agentAccount"] = map[string]any{"env": "ANTHROPIC_API_KEY", "value": "sk-ant-api03-0123456789abcdef"}
	if err := parse(check); err == nil {
		t.Fatal("a check took an agent account")
	}
}

func TestJobLogReplay(t *testing.T) {
	t.Run("a dropped link holds the log, and a reconnect rewinds", func(t *testing.T) {
		root := t.TempDir()
		log, err := openJobLog(root, "job-1")
		if err != nil {
			t.Fatal(err)
		}
		rec := &frameRecorder{}
		_, _ = log.writer("stdout").Write([]byte("one\n"))
		if log.flush(rec.send, 1, false) {
			t.Fatal("pending after a flush on a live socket")
		}
		rec.mu.Lock()
		rec.down = true
		rec.mu.Unlock()
		_, _ = log.writer("stdout").Write([]byte("two\n"))
		if !log.flush(rec.send, 1, false) {
			t.Fatal("a refused frame was counted as sent")
		}
		rec.mu.Lock()
		rec.down = false
		rec.mu.Unlock()
		// The new connection gets the last frames again, then the rest.
		if log.flush(rec.send, 2, false) {
			t.Fatal("pending after the reconnect's flush")
		}
		if got := rec.text("stdout"); got != "one\ntwo\n" {
			t.Fatalf("Lore holds %q", got)
		}
		if rec.frames[1].Offset != 0 {
			t.Fatalf("the reconnect did not rewind: %+v", rec.frames)
		}
	})

	t.Run("a partial character waits for the rest", func(t *testing.T) {
		log, _ := openJobLog(t.TempDir(), "job-utf8")
		rec := &frameRecorder{}
		euro := []byte("€")
		_, _ = log.writer("stdout").Write(euro[:2])
		log.flush(rec.send, 1, false)
		if len(rec.frames) != 0 {
			t.Fatalf("half a character was sent: %+v", rec.frames)
		}
		_, _ = log.writer("stdout").Write(euro[2:])
		log.flush(rec.send, 1, false)
		if rec.text("stdout") != "€" {
			t.Fatalf("Lore holds %q", rec.text("stdout"))
		}
	})

	t.Run("the spool stops at its cap and says so once, and the tail goes on past it (#Q4910)", func(t *testing.T) {
		log, _ := openJobLog(t.TempDir(), "job-big")
		rec := &frameRecorder{}
		chunk := []byte(strings.Repeat("x", 1<<20))
		for i := 0; i < 9; i++ {
			_, _ = log.writer("stdout").Write(chunk)
		}
		for log.flush(rec.send, 1, true) {
		}
		if got := len(rec.text("stdout")); got != 9<<20 {
			t.Fatalf("Lore holds %d bytes, want the %d written", got, 9<<20)
		}
		if info, _ := os.Stat(log.path("stdout")); info.Size() != jobLogCap {
			t.Fatalf("spooled %d bytes, want the %d cap", info.Size(), jobLogCap)
		}
		marked, tail := 0, 0
		for _, f := range rec.frames {
			if f.Truncated {
				marked++
			}
			if f.Head != nil {
				if *f.Head != jobLogCap || f.Offset < jobLogCap {
					t.Fatalf("tail frame at %d says head %d", f.Offset, *f.Head)
				}
				tail++
			} else if f.Offset >= jobLogCap {
				t.Fatalf("a frame past the cap names no head: %d", f.Offset)
			}
		}
		if marked != 1 || tail == 0 {
			t.Fatalf("%d frames said truncated (want 1), %d were tail", marked, tail)
		}
	})

	t.Run("past the cap, Lore gets the head and the latest part, the middle skipped (#Q4910)", func(t *testing.T) {
		log, _ := openJobLog(t.TempDir(), "job-long")
		rec := &frameRecorder{}
		line := func(i int) []byte { return []byte(fmt.Sprintf("line %07d %s\n", i, strings.Repeat("y", 1000))) }
		// The head fills with the socket up, then the socket goes down
		// while 6 MB more are written, then comes back.
		i := 0
		for log.written["stdout"] < jobLogCap {
			_, _ = log.writer("stdout").Write(line(i))
			i++
		}
		for log.flush(rec.send, 1, false) {
		}
		rec.mu.Lock()
		rec.down = true
		rec.mu.Unlock()
		for log.written["stdout"] < jobLogCap+6<<20 {
			_, _ = log.writer("stdout").Write(line(i))
			i++
		}
		log.flush(rec.send, 1, false)
		rec.mu.Lock()
		rec.down = false
		rec.mu.Unlock()
		last := i - 1
		for log.flush(rec.send, 2, true) {
		}
		var tailFrames []connector.LogFrame
		for _, f := range rec.frames {
			if f.Offset > jobLogCap+1<<20 {
				tailFrames = append(tailFrames, f)
			}
		}
		if len(tailFrames) == 0 {
			t.Fatalf("no frame past the gap")
		}
		first := tailFrames[0]
		if !strings.HasPrefix(first.Data, "line ") || first.Head == nil || *first.Head != log.head["stdout"] {
			t.Fatalf("the tail starts %q (head %v)", first.Data[:min(20, len(first.Data))], first.Head)
		}
		end := tailFrames[len(tailFrames)-1]
		if !strings.HasSuffix(end.Data, string(line(last))) || end.Offset+int64(len(end.Data)) != log.written["stdout"] {
			t.Fatalf("the tail does not end with the last line")
		}
		var held int64
		for _, f := range tailFrames {
			held += int64(len(f.Data))
		}
		if held < jobTailKeep || held > 2*jobTailKeep {
			t.Fatalf("the tail sent %d bytes", held)
		}
		if got := log.stderrTail(10); got != "" {
			t.Fatalf("stderr tail = %q", got)
		}
	})

	t.Run("a character cut by the cap is not held back for ever", func(t *testing.T) {
		log, _ := openJobLog(t.TempDir(), "job-rune")
		rec := &frameRecorder{}
		_, _ = log.writer("stdout").Write([]byte(strings.Repeat("x", jobLogCap-1)))
		_, _ = log.writer("stdout").Write([]byte("€€ and on"))
		for log.flush(rec.send, 1, false) {
		}
		if got := rec.text("stdout"); !strings.HasSuffix(got, "€€ and on") {
			t.Fatalf("Lore holds ...%q", got[len(got)-12:])
		}
	})

	t.Run("a job-run redelivered after its end replays the tail, then re-acks", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\necho hello\nexit 2\n")
		w.frames.down = true
		first := w.run("job-offline", w.agentSpec(nil)).last()
		if first.Status != "failed" {
			t.Fatalf("ack = %+v", first)
		}
		w.frames.mu.Lock()
		w.frames.down = false
		w.frames.mu.Unlock()
		// Lore never got the ack, so it redelivers the command.
		rec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "job-offline", Kind: "job-run"}, rec.send)
		if got := w.frames.text("stdout"); got != "hello\n" {
			t.Fatalf("the replay sent %q", got)
		}
		if last := rec.last(); last.Status != "failed" || last.ExitCode == nil || *last.ExitCode != 2 {
			t.Fatalf("re-ack = %+v", last)
		}
		if _, err := os.Stat(jobLogDir(w.f.root, "job-offline")); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("the replayed spool was kept")
		}
	})
}

func TestJobsInventory(t *testing.T) {
	w := newJobWorld(t)
	w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\necho '2.0.14 (Claude Code)'\n")
	w.stub(t, "git", "#!/bin/sh\necho 'git version 2.43.0'\n")
	w.stub(t, "gh", "#!/bin/sh\nexit 1\n")
	// Cloudflare's cf prints its mark before its version (#Q4254).
	w.stub(t, "cf", "#!/bin/sh\necho '\xf0\x9f\x8d\x8a\xe2\x98\x81\xef\xb8\x8f  cf \xc2\xb7 v0.15.0'\n")
	// playwright-cli, optional, with no sign-in (#Q4346).
	w.stub(t, "playwright-cli", "#!/bin/sh\necho '0.1.1'\n")
	inv, _ := w.acts.Inventory(context.Background())
	if inv.Jobs == nil || inv.Jobs.User == "" || !inv.Jobs.Sources || !inv.Jobs.Result || !inv.Jobs.AgentAccounts || inv.Jobs.MaxJobs != 1 || inv.Jobs.MaxReadJobs != 8 {
		t.Fatalf("jobs block = %+v", inv.Jobs)
	}
	// Every adapter's CLI, then docker, node, bun, git, gh, playwright-cli,
	// cf and lore, in that order (#Q4220, #Q4346, #Q4639).
	byName := map[string]connector.InventoryTool{}
	var names []string
	for _, tool := range inv.Jobs.Tools {
		byName[tool.Name] = tool
		names = append(names, tool.Name)
	}
	if strings.Join(names, ",") != "antigravity,claude,copilot,docker,node,bun,git,gh,playwright-cli,cf,lore" {
		t.Fatalf("tools = %v", names)
	}
	// Antigravity and Copilot read messages over ACP (#Q4647, #Q4877), as
	// Claude Code does on its stdin.
	if a := byName["antigravity"]; a.Kind != "agent" || !a.Messages || a.Found {
		t.Fatalf("antigravity = %+v", a)
	}
	if c := byName["copilot"]; c.Kind != "agent" || !c.Messages || c.SignedIn != nil {
		t.Fatalf("copilot = %+v", c)
	}
	if c := byName["claude"]; c.Kind != "agent" || !c.Found || c.Version != "2.0.14" {
		t.Fatalf("claude = %+v", c)
	}
	if c := byName["claude"]; c.SignedIn != nil {
		t.Fatalf("claude's sign-in without JSON status = %+v", c)
	}
	if g := byName["git"]; g.Kind != "tool" || g.Version != "2.43.0" {
		t.Fatalf("git = %+v", g)
	}
	if g := byName["gh"]; !g.Found || !strings.Contains(g.Error, "gh --version exited with status 1") {
		t.Fatalf("gh = %+v", g)
	}
	if c := byName["cf"]; c.Kind != "tool" || !c.Found || c.Version != "0.15.0" || c.Error != "" {
		t.Fatalf("cf = %+v", c)
	}
	if p := byName["playwright-cli"]; p.Kind != "tool" || !p.Found || p.Version != "0.1.1" || p.Error != "" || p.SignedIn != nil {
		t.Fatalf("playwright-cli = %+v", p)
	}
	if err := saveJobsConfig(w.f.root, jobsConfig{}); err != nil {
		t.Fatal(err)
	}
	// A root Bay with no jobs user runs no job (#Q4640).
	w.acts.jobs.runner.switchUser = true
	if inv, _ := w.acts.Inventory(context.Background()); inv.Jobs != nil {
		t.Fatalf("a root bay without a jobs user reported %+v", inv.Jobs)
	}
}

func TestCfIsCloudflares(t *testing.T) {
	if !cfIsCloudflares("\U0001F34A\u2601\uFE0F  cf \u00b7 v0.15.0\n") {
		t.Fatal("Cloudflare's cf was not recognised")
	}
	if cfIsCloudflares("cf version 8.7.0+5b7c3c8.2023-05-01\n") {
		t.Fatal("Cloud Foundry's cf read as Cloudflare's")
	}
	w := newJobWorld(t)
	w.stub(t, "cf", "#!/bin/sh\necho 'cf version 8.7.0+5b7c3c8.2023-05-01'\n")
	u, _ := w.acts.jobs.runner.jobsUser()
	for _, tool := range w.acts.jobs.runner.tools(context.Background(), u) {
		if tool.Name == "cf" && (!tool.Found || tool.Version != "" || !strings.Contains(tool.Error, "not Cloudflare's CLI")) {
			t.Fatalf("Cloud Foundry's cf reads as %+v", tool)
		}
	}
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("condition not reached")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

// The idle guard (#Q4718): a silent agent is poked, then killed.
func TestJobIdleGuard(t *testing.T) {
	t.Run("an agent silent past its idle window is poked once, then killed as timed_out", func(t *testing.T) {
		w := newJobWorld(t)
		// Reads its input, says nothing, never ends: a hang.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\ncat > \""+w.bin+"/claude.stdin\"\n")
		start := time.Now()
		// 60 s of the spec is 3 s here, and as long again after the poke.
		last := w.run("job-idle", w.agentSpec(map[string]any{"timeoutSeconds": 3600, "idleSeconds": 60})).last()
		if last.Status != connector.AckTimedOut || last.ExitCode != nil {
			t.Fatalf("ack = %+v, want timed_out", last)
		}
		if !strings.Contains(last.Reason, "no output for 1 min") || !strings.Contains(last.Reason, "after Bay poked the agent") {
			t.Fatalf("reason = %q", last.Reason)
		}
		if took := time.Since(start); took < 5*time.Second || took > 30*time.Second {
			t.Fatalf("the guard killed the job after %s, want the window and the poke's", took)
		}
		stdin, _ := os.ReadFile(filepath.Join(w.bin, "claude.stdin"))
		if n := strings.Count(string(stdin), "has written nothing for 1 min"); n != 1 {
			t.Fatalf("the agent was poked %d times: %q", n, stdin)
		}
		if stderr := w.frames.text("stderr"); !strings.Contains(stderr, "poking it") {
			t.Fatalf("the log does not say it poked: %q", stderr)
		}
	})

	t.Run("an agent that answers the poke runs on", func(t *testing.T) {
		w := newJobWorld(t)
		// Silent until a second message arrives, which it answers, then ends.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
n=0
while IFS= read -r line; do
  n=$((n+1))
  if [ $n = 2 ]; then
    echo '{"type":"result","is_error":false,"result":"awake"}'
    exit 0
  fi
done
`)
		last := w.run("job-wakes", w.agentSpec(map[string]any{"timeoutSeconds": 3600, "idleSeconds": 60})).last()
		if last.Status != "done" || last.Result != "awake" {
			t.Fatalf("ack = %+v, want done after the poke", last)
		}
	})

	t.Run("an agent that answers the poke and goes silent again is not poked twice, and is killed", func(t *testing.T) {
		w := newJobWorld(t)
		// Answers every message with a line, then waits: the dead-task case.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nwhile IFS= read -r line; do printf '%s\\n' \"$line\" >> \""+w.bin+"/claude.stdin\"; echo '{\"type\":\"system\",\"subtype\":\"heard\"}'; done\n")
		start := time.Now()
		last := w.run("job-again", w.agentSpec(map[string]any{"timeoutSeconds": 3600, "idleSeconds": 60})).last()
		if last.Status != connector.AckTimedOut || !strings.Contains(last.Reason, "again after the agent answered") {
			t.Fatalf("ack = %+v, want timed_out after a second silence", last)
		}
		if took := time.Since(start); took > 40*time.Second {
			t.Fatalf("the guard took %s", took)
		}
		stdin, _ := os.ReadFile(filepath.Join(w.bin, "claude.stdin"))
		if n := strings.Count(string(stdin), "has written nothing for 1 min"); n != 1 {
			t.Fatalf("the agent was poked %d times: %q", n, stdin)
		}
	})

	t.Run("a job that writes keeps its idle clock at zero", func(t *testing.T) {
		w := newJobWorld(t)
		// 4 s of output, one line every 0.5 s, past the 3 s window.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nfor i in 1 2 3 4 5 6 7 8; do echo tick; sleep 0.5; done\n")
		last := w.run("job-busy", w.agentSpec(map[string]any{"timeoutSeconds": 3600, "idleSeconds": 60})).last()
		if last.Status != "done" {
			t.Fatalf("ack = %+v, want done", last)
		}
		if strings.Contains(w.frames.text("stderr"), "poking it") {
			t.Fatal("a job that kept writing was poked")
		}
	})
}

func TestJobFinishingGrace(t *testing.T) {
	// The CLI writes its final result, Bay closes its input, and it never
	// exits: something it started still holds it (#Q4918).
	hang := func(result string, isError bool) string {
		return `#!/bin/sh
[ "$1" = auth ] && exit 0
IFS= read -r line
echo '{"type":"result","is_error":` + fmt.Sprint(isError) + `,"result":"` + result + `"}'
exec sleep 600
`
	}

	t.Run("a CLI that does not exit after its last turn is stopped after the grace, and the job is done", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", hang("shipped", false))
		start := time.Now()
		last := w.run("job-linger", w.agentSpec(map[string]any{"timeoutSeconds": 3600})).last()
		if last.Status != "done" || last.Result != "shipped" {
			t.Fatalf("ack = %+v, want done with the result", last)
		}
		// 60 s of grace is 3 s here, and the idle guard's 20 min would be 60 s.
		if took := time.Since(start); took < 2*time.Second || took > 20*time.Second {
			t.Fatalf("the job ended after %s, want the grace", took)
		}
		if stderr := w.frames.text("stderr"); !strings.Contains(stderr, "did not exit within 1 min of its last turn") || strings.Contains(stderr, "poking it") {
			t.Fatalf("the log = %q", stderr)
		}
	})

	t.Run("a lingering CLI whose last turn was an error fails with its words", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", hang("the build broke", true))
		last := w.run("job-linger-err", w.agentSpec(map[string]any{"timeoutSeconds": 3600})).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "the build broke") {
			t.Fatalf("ack = %+v, want failed with the error result", last)
		}
	})

	t.Run("a CLI that exits on its own after its last turn ends as before", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nIFS= read -r line\necho '{\"type\":\"result\",\"is_error\":false,\"result\":\"OK\"}'\ncat >/dev/null\n")
		last := w.run("job-exits", w.agentSpec(map[string]any{"timeoutSeconds": 3600})).last()
		if last.Status != "done" || last.Result != "OK" || last.ExitCode == nil || *last.ExitCode != 0 {
			t.Fatalf("ack = %+v", last)
		}
		if strings.Contains(w.frames.text("stderr"), "did not exit") {
			t.Fatal("a CLI that exited was said to linger")
		}
	})
}

func TestJobIdleGuardSkipsJSONRuns(t *testing.T) {
	w := newJobWorld(t)
	// Silent past the window, then its one JSON result: a chat turn.
	w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nsleep 7\necho '{\"type\":\"result\",\"is_error\":false,\"result\":\"OK\"}'\n")
	last := w.run("job-json-quiet", w.agentSpec(map[string]any{"output": "json", "timeoutSeconds": 3600, "idleSeconds": 60})).last()
	if last.Status != "done" {
		t.Fatalf("ack = %+v: a JSON run was killed for its silence", last)
	}
}
