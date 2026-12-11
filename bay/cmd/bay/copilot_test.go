package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
A fake Copilot CLI speaking ACP (#Q4647), for the job tests: the test binary
itself, run again with BAY_FAKE_COPILOT naming its scenario. It records its
arguments, its environment and every line Bay writes to it under
BAY_FAKE_DIR, and answers as Copilot 1.0.117 did in #Q4645's runs
(testdata/copilot-acp).
*/
func init() {
	mode := os.Getenv("BAY_FAKE_COPILOT")
	if mode == "" {
		return
	}
	os.Exit(fakeCopilot(mode, os.Getenv("BAY_FAKE_DIR")))
}

func fakeCopilot(mode, dir string) int {
	_ = os.WriteFile(filepath.Join(dir, "args"), []byte(strings.Join(os.Args[1:], "\n")), 0o644)
	_ = os.WriteFile(filepath.Join(dir, "env"), []byte(strings.Join(os.Environ(), "\n")), 0o644)
	stdin, _ := os.OpenFile(filepath.Join(dir, "stdin.jsonl"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	defer stdin.Close()
	out := bufio.NewWriter(os.Stdout)
	emit := func(v any) {
		raw, _ := json.Marshal(v)
		out.Write(append(raw, '\n'))
		out.Flush()
	}
	update := func(u map[string]any) {
		emit(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": "s-1", "update": u}})
	}
	chunk := func(text string) {
		update(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": text}})
	}
	usage := map[string]any{"inputTokens": 63038, "outputTokens": 164, "totalTokens": 63202}
	var firstPrompt json.RawMessage
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<20)
	for in.Scan() {
		line := in.Bytes()
		stdin.Write(append(append([]byte{}, line...), '\n'))
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.Unmarshal(line, &m)
		switch m.Method {
		case "initialize":
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"protocolVersion": 1,
				"agentCapabilities": map[string]any{"loadSession": true}}})
		case "session/new":
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"sessionId": "s-1"}})
		case "session/load":
			// Copilot replays the conversation, then answers (#Q4645's
			// recording): an unknown session is an error.
			var p struct {
				Params struct {
					SessionID string `json:"sessionId"`
				} `json:"params"`
			}
			_ = json.Unmarshal(line, &p)
			history, err := os.ReadFile(filepath.Join(dir, "history"))
			if p.Params.SessionID != "s-1" || err != nil {
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "error": map[string]any{"code": -32002, "message": "Session not found"}})
				continue
			}
			for _, said := range strings.Split(strings.TrimSpace(string(history)), "\n") {
				update(map[string]any{"sessionUpdate": "user_message_chunk", "content": map[string]any{"type": "text", "text": said}})
				chunk("Noted: " + said)
			}
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{}})
		case "session/prompt":
			switch {
			case mode == "session":
				// Remembers every prompt of the session, and says them.
				var p struct {
					Params struct {
						Prompt []struct {
							Text string `json:"text"`
						} `json:"prompt"`
					} `json:"params"`
				}
				_ = json.Unmarshal(line, &p)
				said := p.Params.Prompt[0].Text
				history, _ := os.ReadFile(filepath.Join(dir, "history"))
				_ = os.WriteFile(filepath.Join(dir, "history"), append(history, []byte(said+"\n")...), 0o644)
				chunk(strings.TrimSpace("I remember: " + strings.Join(strings.Split(strings.TrimSpace(string(history)), "\n"), " | ")))
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			case mode == "poke" && firstPrompt == nil:
				// The first turn runs a tool and waits: the poke cancels it.
				firstPrompt = m.ID
				update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "c1", "title": "sleep 12", "kind": "execute", "status": "pending"})
				os.WriteFile(filepath.Join(dir, "waiting"), nil, 0o644)
			case mode == "poke":
				chunk("Info: Operation cancelled by user")
				update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "c2", "title": "lore-ping", "kind": "other", "status": "pending"})
				update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "c2", "status": "completed"})
				chunk("Poked, ")
				chunk("BANANA")
				emit(map[string]any{"jsonrpc": "2.0", "id": firstPrompt, "result": map[string]any{"stopReason": "cancelled", "usage": usage}})
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			case mode == "quota":
				chunk("Error: Execution failed: CAPIError: 402 You have no quota")
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn"}})
			case mode == "asks":
				// The agent's own requests, answered before the turn ends.
				emit(map[string]any{"jsonrpc": "2.0", "id": 100, "method": "session/request_permission", "params": map[string]any{
					"sessionId": "s-1", "toolCall": map[string]any{"toolCallId": "c1"},
					"options": []map[string]any{{"optionId": "no", "kind": "reject_once"}, {"optionId": "yes", "kind": "allow_once"}}}})
				emit(map[string]any{"jsonrpc": "2.0", "id": 101, "method": "fs/read_text_file", "params": map[string]any{"path": "/etc/passwd"}})
				firstPrompt = m.ID
			default:
				chunk("Hello from ")
				chunk("Copilot")
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			}
		case "":
			// A response to one of the fake's own requests.
			if mode == "asks" && strings.Contains(string(line), `"id":101`) {
				chunk("asked")
				emit(map[string]any{"jsonrpc": "2.0", "id": firstPrompt, "result": map[string]any{"stopReason": "end_turn"}})
			}
		}
	}
	fmt.Fprintln(os.Stderr, "stdin closed")
	return 0
}

// stubCopilot puts the fake on the jobs PATH, its records in a directory the
// test reads.
func stubCopilot(t *testing.T, w *jobWorld, mode string) string {
	t.Helper()
	return stubCopilotIn(t, w, mode, t.TempDir())
}

// stubCopilotIn is stubCopilot keeping its records in dir, so a later run
// finds what an earlier one left (a session's history).
func stubCopilotIn(t *testing.T, w *jobWorld, mode, dir string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	w.stub(t, "copilot", fmt.Sprintf(`#!/bin/sh
[ "$1" = --version ] && echo 'GitHub Copilot CLI 1.0.117.' && exit 0
BAY_FAKE_COPILOT=%s BAY_FAKE_DIR=%s exec %s "$@"
`, mode, dir, exe))
	return dir
}

func copilotSpec(w *jobWorld, overrides map[string]any) []byte {
	m := map[string]any{"agent": "copilot",
		"agentAccount": map[string]any{"env": "COPILOT_GITHUB_TOKEN", "value": "github_pat_11AAAAAAA0123456789abcdef"}}
	for k, v := range overrides {
		m[k] = v
	}
	return w.agentSpec(m)
}

func newCopilotWorld(t *testing.T) *jobWorld {
	w := newJobWorld(t)
	home := t.TempDir()
	w.acts.jobs.runner.copilotHome = func(string) string { return home }
	return w
}

func TestCopilotJob(t *testing.T) {
	t.Run("drives copilot over ACP: the prompt, Lore's server with its key in a header, and the reply", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "reply")
		rec := w.run("job-cp", copilotSpec(w, map[string]any{"model": "auto"}))
		last := rec.last()
		if last.Status != "done" || last.Result != "Hello from Copilot" || last.ExitCode == nil || *last.ExitCode != 0 {
			t.Fatalf("ack = %+v", last)
		}
		if last.Totals == nil || last.Totals.InputTokens == nil || *last.Totals.InputTokens != 63038 || *last.Totals.OutputTokens != 164 {
			t.Fatalf("totals = %+v", last.Totals)
		}
		args, _ := os.ReadFile(filepath.Join(dir, "args"))
		want := "--acp\n--allow-all-tools\n--no-ask-user\n--no-auto-update\n--disable-builtin-mcps\n--secret-env-vars=COPILOT_GITHUB_TOKEN\n--model\nauto"
		if string(args) != want {
			t.Fatalf("args = %q", args)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		lines := strings.Split(strings.TrimSpace(string(stdin)), "\n")
		if len(lines) != 3 || !strings.Contains(lines[0], `"method":"initialize"`) || !strings.Contains(lines[0], `"clientCapabilities":{}`) {
			t.Fatalf("Bay wrote %q", stdin)
		}
		if !strings.Contains(lines[1], `"method":"session/new"`) || !strings.Contains(lines[1], `"value":"Bearer lore_job_0123456789abcdef"`) ||
			!strings.Contains(lines[1], `"url":"`+w.sink.URL+`/mcp"`) {
			t.Fatalf("session/new = %s", lines[1])
		}
		if !strings.Contains(lines[2], `"text":"Triage the inbox."`) || !strings.Contains(lines[2], `"sessionId":"s-1"`) {
			t.Fatalf("session/prompt = %s", lines[2])
		}
		// The log is the stream both ways, the key and the token never in it.
		log := w.frames.text("stdout")
		for _, want := range []string{`"method":"initialize"`, `"Bearer <redacted>"`, `"text":"Triage the inbox."`, `"stopReason":"end_turn"`} {
			if !strings.Contains(log, want) {
				t.Fatalf("the log lacks %s: %s", want, log)
			}
		}
		for _, line := range strings.Split(strings.TrimSpace(log), "\n") {
			if !json.Valid([]byte(line)) {
				t.Fatalf("a log line is no JSON: %q", line)
			}
		}
		all := log + w.frames.text("stderr")
		if strings.Contains(all, "lore_job_0123456789abcdef") || strings.Contains(all, "github_pat_11AAAAAAA0123456789abcdef") {
			t.Fatalf("a secret reached the log: %s", all)
		}
	})

	t.Run("the token in the agent's environment only, the key not at all, and nothing of the host's", func(t *testing.T) {
		for _, name := range []string{"GH_TOKEN", "GITHUB_TOKEN", "COPILOT_PROVIDER_BASE_URL", "COPILOT_PROVIDER_API_KEY", "COPILOT_HOME", "GH_HOST", "COPILOT_GH_HOST"} {
			t.Setenv(name, "host-"+strings.ToLower(name))
		}
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "reply")
		if last := w.run("job-env", copilotSpec(w, nil)).last(); last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		raw, _ := os.ReadFile(filepath.Join(dir, "env"))
		env := strings.Split(string(raw), "\n")
		if !slices.Contains(env, "COPILOT_GITHUB_TOKEN=github_pat_11AAAAAAA0123456789abcdef") || !slices.Contains(env, "COPILOT_AUTO_UPDATE=false") {
			t.Fatalf("env = %q", env)
		}
		for _, e := range env {
			name, _, _ := strings.Cut(e, "=")
			// BAY_FAKE_* are the stub's own.
			if strings.HasPrefix(name, "BAY_FAKE_") || name == "PWD" || name == "SHLVL" || name == "_" {
				continue
			}
			if strings.HasPrefix(name, "GH_") || name == "GITHUB_TOKEN" || strings.HasPrefix(name, "COPILOT_PROVIDER") ||
				name == "COPILOT_HOME" || name == "COPILOT_GH_HOST" || name == jobKeyEnv {
				t.Fatalf("%s reached a copilot run", e)
			}
		}
		args, _ := os.ReadFile(filepath.Join(dir, "args"))
		if strings.Contains(string(args), "github_pat_") || strings.Contains(string(args), "lore_job_") {
			t.Fatalf("a secret on the command line: %q", args)
		}
	})

	t.Run("the host's --copilot-host reaches a copilot run as COPILOT_GH_HOST, and the machine's GH_HOST still does not", func(t *testing.T) {
		t.Setenv("GH_HOST", "host-gh-host")
		t.Setenv("COPILOT_GH_HOST", "host-copilot-gh-host")
		w := newCopilotWorld(t)
		if err := cmdConfigJobs([]string{"--root", w.f.root, "--copilot-host", "Acme.GHE.com"}); err != nil {
			t.Fatal(err)
		}
		if cfg, _ := loadJobsConfig(w.f.root); cfg.CopilotHost != "acme.ghe.com" || cfg.User == "" {
			t.Fatalf("config = %+v", cfg)
		}
		dir := stubCopilot(t, w, "reply")
		if last := w.run("job-ghe", copilotSpec(w, nil)).last(); last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		raw, _ := os.ReadFile(filepath.Join(dir, "env"))
		var hosts []string
		for _, e := range strings.Split(string(raw), "\n") {
			if name, _, _ := strings.Cut(e, "="); strings.HasSuffix(name, "GH_HOST") {
				hosts = append(hosts, e)
			}
		}
		if !slices.Equal(hosts, []string{"COPILOT_GH_HOST=acme.ghe.com"}) {
			t.Fatalf("the run's GitHub hosts = %q", hosts)
		}

		// A Claude job on the same host never gets it.
		w.stub(t, "claude", "#!/bin/sh\n[ \"$1\" = auth ] && exit 0\nenv > \""+w.bin+"/claude.env\"\n")
		if last := w.run("job-claude", w.agentSpec(nil)).last(); last.Status != "done" {
			t.Fatalf("claude ack = %+v", last)
		}
		claudeEnv, err := os.ReadFile(filepath.Join(w.bin, "claude.env"))
		if err != nil {
			t.Fatal(err)
		}
		if strings.Contains(string(claudeEnv), "GH_HOST") {
			t.Fatalf("a GitHub host reached a claude run: %s", claudeEnv)
		}

		// Reset, the next copilot run has none.
		if err := cmdConfigJobs([]string{"--root", w.f.root, "--copilot-host-reset"}); err != nil {
			t.Fatal(err)
		}
		if last := w.run("job-ghe-reset", copilotSpec(w, nil)).last(); last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		raw, _ = os.ReadFile(filepath.Join(dir, "env"))
		if strings.Contains(string(raw), "GH_HOST") {
			t.Fatal("COPILOT_GH_HOST outlived its reset")
		}
	})

	t.Run("--copilot-host takes a bare hostname and refuses anything else", func(t *testing.T) {
		w := newCopilotWorld(t)
		for _, raw := range []string{"https://acme.ghe.com", "acme.ghe.com:443", "acme.ghe.com/api", "localhost", "",
			"-acme.ghe.com", "acme..ghe.com", "acme ghe.com", "acme.ghe.com\nGH_TOKEN=x", strings.Repeat("a", 64) + ".ghe.com"} {
			if err := cmdConfigJobs([]string{"--root", w.f.root, "--copilot-host", raw}); err == nil {
				t.Errorf("--copilot-host %q was accepted", raw)
			}
		}
		if cfg, _ := loadJobsConfig(w.f.root); cfg.CopilotHost != "" {
			t.Fatalf("a refused host was saved: %+v", cfg)
		}
		for raw, want := range map[string]string{"acme.ghe.com": "acme.ghe.com", " Acme.GHE.com. ": "acme.ghe.com", "github.example-corp.com": "github.example-corp.com"} {
			if got, err := cleanCopilotHost(raw); err != nil || got != want {
				t.Errorf("cleanCopilotHost(%q) = %q, %v", raw, got, err)
			}
		}
	})

	t.Run("a poke is one more prompt: it cancels the running turn and the job ends on the poke's reply", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "poke")
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-cp-poke", copilotSpec(w, map[string]any{"timeoutSeconds": 3600})) }()
		waitFor(t, func() bool { _, err := os.Stat(filepath.Join(dir, "waiting")); return err == nil })
		poke := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-cp", Kind: "job-message", JobCommandID: "job-cp-poke", Message: "End with BANANA."}, poke.send)
		if last := poke.last(); last.Status != "done" {
			t.Fatalf("poke ack = %+v", last)
		}
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" || last.Result != "Poked, BANANA" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("the poked job did not end")
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		if strings.Count(string(stdin), `"method":"session/prompt"`) != 2 || !strings.Contains(string(stdin), `"text":"End with BANANA."`) {
			t.Fatalf("Bay wrote %s", stdin)
		}
		if !strings.Contains(w.frames.text("stderr"), "stdin closed") {
			t.Fatal("the agent never read the end of its input")
		}
	})

	t.Run("a session is recorded, then resumed by session/load with Copilot's id: the second turn remembers the first (#Q4649)", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := t.TempDir()
		const session = "0b6f8c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d"
		stubCopilotIn(t, w, "session", dir)
		first := w.run("job-s1", copilotSpec(w, map[string]any{"output": "json", "prompt": "My name is Ada.",
			"session": map[string]any{"id": session}})).last()
		if first.Status != "done" || first.Result != "I remember:" {
			t.Fatalf("first = %+v", first)
		}
		recorded, err := os.ReadFile(acpSessions(w.f.root, "acme", session))
		if err != nil || strings.TrimSpace(string(recorded)) != "s-1" {
			t.Fatalf("recorded = %q %v", recorded, err)
		}
		_ = os.Remove(filepath.Join(dir, "stdin.jsonl"))
		second := w.run("job-s2", copilotSpec(w, map[string]any{"output": "json", "prompt": "What is my name?",
			"session": map[string]any{"id": session, "resume": true}})).last()
		// The replayed conversation is not this turn's reply.
		if second.Status != "done" || second.Result != "I remember: My name is Ada." {
			t.Fatalf("second = %+v", second)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		lines := strings.Split(strings.TrimSpace(string(stdin)), "\n")
		if len(lines) != 3 || !strings.Contains(lines[1], `"method":"session/load"`) || !strings.Contains(lines[1], `"sessionId":"s-1"`) ||
			!strings.Contains(lines[1], `"value":"Bearer lore_job_0123456789abcdef"`) || strings.Contains(string(stdin), "session/new") {
			t.Fatalf("Bay wrote %q", stdin)
		}
		if log := w.frames.textOf("job-s2", "stdout"); strings.Contains(log, "lore_job_0123456789abcdef") || !strings.Contains(log, `"method":"session/load"`) {
			t.Fatalf("log = %s", log)
		}
	})

	t.Run("a resume of a session this bay never recorded starts a new one, recorded, and says so", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "session")
		const session = "1b6f8c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d"
		last := w.run("job-s3", copilotSpec(w, map[string]any{"session": map[string]any{"id": session, "resume": true}})).last()
		if last.Status != "done" || last.Result != "I remember:" {
			t.Fatalf("ack = %+v", last)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		if !strings.Contains(string(stdin), `"method":"session/new"`) || strings.Contains(string(stdin), "session/load") {
			t.Fatalf("Bay wrote %q", stdin)
		}
		if log := w.frames.text("stdout") + w.frames.text("stderr") + w.frames.text("bay"); !strings.Contains(log, "no conversation "+session+" recorded on this bay") {
			t.Fatalf("log = %s", log)
		}
		if recorded, _ := os.ReadFile(acpSessions(w.f.root, "acme", session)); strings.TrimSpace(string(recorded)) != "s-1" {
			t.Fatalf("recorded = %q", recorded)
		}
	})

	t.Run("a recorded session the agent cannot load fails the job with its words", func(t *testing.T) {
		w := newCopilotWorld(t)
		stubCopilot(t, w, "session")
		const session = "2b6f8c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d"
		if err := (&acpSession{file: acpSessions(w.f.root, "acme", session)}).record("s-gone"); err != nil {
			t.Fatal(err)
		}
		last := w.run("job-s4", copilotSpec(w, map[string]any{"session": map[string]any{"id": session, "resume": true}})).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "Session not found") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("a turn Copilot could not run fails the job, its quota error named so", func(t *testing.T) {
		w := newCopilotWorld(t)
		stubCopilot(t, w, "quota")
		last := w.run("job-quota", copilotSpec(w, nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "quota_exceeded: Execution failed: CAPIError: 402") || last.Result != "" {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("answers the agent's own requests: permission allowed, anything else refused", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "asks")
		if last := w.run("job-asks", copilotSpec(w, nil)).last(); last.Status != "done" || last.Result != "asked" {
			t.Fatalf("ack = %+v", last)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		if !strings.Contains(string(stdin), `{"id":100,"jsonrpc":"2.0","result":{"outcome":{"optionId":"yes","outcome":"selected"}}}`) {
			t.Fatalf("the permission was answered %s", stdin)
		}
		if !strings.Contains(string(stdin), `{"error":{"code":-32601,"message":"bay answers no fs/read_text_file`) {
			t.Fatalf("fs/read_text_file was answered %s", stdin)
		}
	})

	t.Run("a model provider in the host's Copilot config fails the job at start", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := stubCopilot(t, w, "reply")
		home := w.acts.jobs.runner.copilotHome("")
		os.WriteFile(filepath.Join(home, "settings.json"), []byte("// User settings\n{\"model\":\"llama\",\"modelProviderId\":\"ollama\"}\n"), 0o644)
		last := w.run("job-byok", copilotSpec(w, nil)).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, `modelProviderId "ollama"`) {
			t.Fatalf("ack = %+v", last)
		}
		if _, err := os.Stat(filepath.Join(dir, "args")); err == nil {
			t.Fatal("copilot ran")
		}
		os.WriteFile(filepath.Join(home, "settings.json"), []byte(`{"model":"claude-opus-5"}`), 0o644)
		os.WriteFile(filepath.Join(home, "providers.json"), []byte(`{"providers":[{"id":"ollama","baseUrl":"http://127.0.0.1:11434/v1"}]}`), 0o644)
		if last := w.run("job-byok-2", copilotSpec(w, nil)).last(); last.Status != "failed" || !strings.Contains(last.Reason, "declares 1 model provider") {
			t.Fatalf("ack = %+v", last)
		}
		os.Remove(filepath.Join(home, "providers.json"))
		if last := w.run("job-model", copilotSpec(w, nil)).last(); last.Status != "done" {
			t.Fatalf("a host model alone failed the job: %+v", last)
		}
	})

	t.Run("names the host's own MCP servers in the log", func(t *testing.T) {
		w := newCopilotWorld(t)
		stubCopilot(t, w, "reply")
		home := w.acts.jobs.runner.copilotHome("")
		os.WriteFile(filepath.Join(home, "mcp-config.json"), []byte(`{"mcpServers":{"playwright":{},"Lore":{}}}`), 0o644)
		if last := w.run("job-mcp", copilotSpec(w, nil)).last(); last.Status != "done" {
			t.Fatalf("ack = %+v", last)
		}
		if !strings.Contains(w.frames.text("stderr"), "Copilot MCP servers load beside Lore's: Lore, playwright") {
			t.Fatalf("stderr = %s", w.frames.text("stderr"))
		}
	})
}

func TestCopilotRefusals(t *testing.T) {
	sink := "https://lore.example.app"
	base := func(over map[string]any) []byte {
		m := map[string]any{"kind": "agent", "agent": "copilot", "project": "acme", "workspace": "triage",
			"key": "lore_job_0123456789abcdef", "mcpUrl": sink + "/mcp", "prompt": "Triage.", "timeoutSeconds": 60,
			"agentAccount": map[string]any{"env": "COPILOT_GITHUB_TOKEN", "value": "github_pat_11AAAAAAA0123456789abcdef"}}
		for k, v := range over {
			if v == nil {
				delete(m, k)
			} else {
				m[k] = v
			}
		}
		raw, _ := json.Marshal(m)
		return raw
	}
	for name, c := range map[string]struct {
		over map[string]any
		want string
	}{
		"a check":                       {map[string]any{"kind": "check", "project": nil, "workspace": nil, "key": nil, "mcpUrl": nil, "prompt": nil, "agentAccount": nil}, "copilot runs no check"},
		"a Claude account":              {map[string]any{"agentAccount": map[string]any{"env": "CLAUDE_CODE_OAUTH_TOKEN", "value": "sk-ant-oat01-0123456789abcdef"}}, `"CLAUDE_CODE_OAUTH_TOKEN" is not one copilot reads`},
		"the Copilot token on claude":   {map[string]any{"agent": "claude"}, `"COPILOT_GITHUB_TOKEN" is not one claude reads`},
		"GH_TOKEN as a Copilot account": {map[string]any{"agentAccount": map[string]any{"env": "GH_TOKEN", "value": "github_pat_11AAAAAAA0123456789abcdef"}}, `"GH_TOKEN" is not one copilot reads`},
	} {
		t.Run(name+" is refused", func(t *testing.T) {
			_, err := parseJobSpec(base(c.over), sink)
			if err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatalf("err = %v, want %q", err, c.want)
			}
		})
	}
	t.Run("a stream run, a JSON run and a session are accepted (#Q4649)", func(t *testing.T) {
		for _, over := range []map[string]any{nil, {"output": "json"},
			{"session": map[string]any{"id": "0b6f8c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d", "resume": true}}} {
			if _, err := parseJobSpec(base(over), sink); err != nil {
				t.Fatalf("%v: %v", over, err)
			}
		}
	})
}

// The result reader on Copilot's own recorded streams (#Q4645).
func TestCopilotResult(t *testing.T) {
	read := func(t *testing.T, file string) *acpResult {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join("testdata", "copilot-acp", file))
		if err != nil {
			t.Fatal(err)
		}
		r := &acpResult{}
		s := newResultScanner(r)
		s.Write(raw)
		return r
	}
	t.Run("a poked run: the reply after the last tool call, the last turn's usage", func(t *testing.T) {
		r := read(t, "midturn.jsonl")
		reply, isError, ok := r.Final()
		if !ok || isError || reply != "The command returned `first-done`; Lore returned `pong`. BANANA" {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
		totals, counted := r.Totals()
		if !counted || *totals.InputTokens != 63038 || *totals.OutputTokens != 164 || totals.Turns != nil || totals.CostUSD != nil {
			t.Fatalf("totals = %+v", totals)
		}
	})
	t.Run("a prompt Copilot could not run is an error result", func(t *testing.T) {
		reply, isError, ok := read(t, "badmodel.jsonl").Final()
		if !ok || !isError || reply != `Execution failed: Model "no-such-model" is not available.` {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
	})
	t.Run("a poked turn's cancel notice is not part of the reply, with or without a tool call", func(t *testing.T) {
		r := &acpResult{}
		for _, line := range []string{
			`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Working"}}}}`,
			`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Info: Operation cancelled by user"}}}}`,
			`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Summary."}}}}`,
			`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"cancelled","usage":{"inputTokens":10,"outputTokens":2}}}`,
			`{"jsonrpc":"2.0","id":4,"result":{"stopReason":"end_turn","usage":{"inputTokens":10,"outputTokens":2}}}`,
		} {
			r.Line([]byte(line))
		}
		if reply, isError, ok := r.Final(); !ok || isError || reply != "Summary." {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
	})
	t.Run("a turn that runs out of quota after a model call is an error too", func(t *testing.T) {
		r := &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Error: Execution failed: CAPIError: 402 quota exceeded"}}}}`))
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":10,"outputTokens":2}}}`))
		if reply, isError, _ := r.Final(); !isError || !strings.HasPrefix(reply, "quota_exceeded: Execution failed") {
			t.Fatalf("final = %q %v", reply, isError)
		}
		// A reply that merely quotes an error is still a reply.
		r = &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Error: handling was wrong in parse.go, fixed."}}}}`))
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":10,"outputTokens":2}}}`))
		if _, isError, _ := r.Final(); isError {
			t.Fatal("a reply starting Error: after a model call read as an error")
		}
	})
	t.Run("a JSON-RPC error on a prompt is one too, its quota named", func(t *testing.T) {
		r := &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"You have exceeded your monthly quota"}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || reply != "quota_exceeded: You have exceeded your monthly quota" {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
	})
	t.Run("context-size cutoffs normalize with context_limit prefix, distinct from quota (#Q4982)", func(t *testing.T) {
		// JSON-RPC error with context_length_exceeded.
		r := &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"context_length_exceeded: maximum context length is 200000 tokens"}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || !strings.HasPrefix(reply, "context_limit: ") {
			t.Fatalf("jsonrpc context error = %q %v %v", reply, isError, ok)
		}
		// Error chunk after a model call with usage.
		r = &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Error: Prompt is too long"}}}}`))
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn","usage":{"inputTokens":200000,"outputTokens":10}}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || reply != "context_limit: Prompt is too long" {
			t.Fatalf("chunk context error = %q %v %v", reply, isError, ok)
		}
		// Fatal max_tokens stopReason.
		r = &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"max_tokens","usage":{"inputTokens":199000,"outputTokens":1000}}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || !strings.HasPrefix(reply, "context_limit: ") {
			t.Fatalf("max_tokens stopReason = %q %v %v", reply, isError, ok)
		}
		// Quota error mentioning tokens still stays quota_exceeded.
		r = &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","id":3,"error":{"code":-32000,"message":"RESOURCE_EXHAUSTED: token limit quota exceeded"}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || !strings.HasPrefix(reply, "quota_exceeded: ") {
			t.Fatalf("quota error = %q %v %v", reply, isError, ok)
		}
	})
}

func TestCopilotHost(t *testing.T) {
	t.Run("lists the host's MCP servers, sorted, comments dropped", func(t *testing.T) {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "mcp-config.json"), []byte("// managed\n{\"mcpServers\":{\"playwright\":{},\"Lore\":{}}}"), 0o644)
		if got := copilotHostMCPServers(dir); !slices.Equal(got, []string{"Lore", "playwright"}) {
			t.Fatalf("servers = %q", got)
		}
		if got := copilotHostMCPServers(t.TempDir()); len(got) != 0 {
			t.Fatalf("servers of an empty home = %q", got)
		}
		if c := copilotMCPCheck([]string{"playwright"}); !c.OK || !strings.Contains(c.Detail, "playwright: loaded beside Lore's") {
			t.Fatalf("check = %+v", c)
		}
	})
	t.Run("a config that does not parse fails the job, Copilot's own provider does not", func(t *testing.T) {
		dir := t.TempDir()
		os.WriteFile(filepath.Join(dir, "settings.json"), []byte(`{"modelProviderId":"copilot"}`), 0o644)
		if why := copilotProviderOverride(dir); why != "" {
			t.Fatal(why)
		}
		// A link the jobs user planted is not followed.
		os.Symlink("/dev/zero", filepath.Join(dir, "mcp-config.json"))
		if got := copilotHostMCPServers(dir); len(got) != 0 {
			t.Fatalf("servers through a link = %q", got)
		}
		os.Symlink("/dev/zero", filepath.Join(dir, "providers.json"))
		if why := copilotProviderOverride(dir); !strings.Contains(why, "not a regular file") {
			t.Fatalf("why = %q", why)
		}
		os.Remove(filepath.Join(dir, "providers.json"))
		os.WriteFile(filepath.Join(dir, "providers.json"), []byte(`{not json`), 0o644)
		if why := copilotProviderOverride(dir); !strings.Contains(why, "does not parse") {
			t.Fatalf("why = %q", why)
		}
	})
	t.Run("setup names copilot's install line when no agent CLI is found", func(t *testing.T) {
		lines := setupMissing([]connector.InventoryTool{{Name: "claude", Kind: "agent"}, {Name: "copilot", Kind: "agent"}, {Name: "git", Found: true}}, "bay-agent")
		if !strings.Contains(strings.Join(lines, "\n"), "npm install --prefix ~/.npm-global -g @github/copilot") {
			t.Fatalf("lines = %q", lines)
		}
	})
}
