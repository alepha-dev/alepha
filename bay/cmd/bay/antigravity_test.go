package main

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
A fake Antigravity CLI (`agy`) speaking ACP (#Q4877), for the job tests: the
test binary itself, run again with BAY_FAKE_AGY naming its scenario. It records
its arguments, its environment and every line Bay writes to it under
BAY_FAKE_DIR, and answers as `agy 1.5.27` did in the recorded fixtures under
testdata/antigravity-acp.
*/
func init() {
	mode := os.Getenv("BAY_FAKE_AGY")
	if mode == "" {
		return
	}
	os.Exit(fakeAgy(mode, os.Getenv("BAY_FAKE_DIR")))
}

func fakeAgy(mode, dir string) int {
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
		emit(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{"sessionId": "agy-s1", "update": u}})
	}
	chunk := func(text string) {
		update(map[string]any{"sessionUpdate": "agent_message_chunk", "content": map[string]any{"type": "text", "text": text}})
	}
	usage := map[string]any{
		"inputTokens": 2561, "outputTokens": 29, "cachedReadTokens": 8192,
		"cachedWriteTokens": 0, "thoughtTokens": 27, "totalTokens": 10782,
	}
	var firstPrompt json.RawMessage
	var chosenModel string
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(make([]byte, 1<<20), 1<<20)
	for in.Scan() {
		line := in.Bytes()
		stdin.Write(append(append([]byte{}, line...), '\n'))
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params json.RawMessage `json:"params"`
		}
		_ = json.Unmarshal(line, &m)
		switch m.Method {
		case "initialize":
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{
				"protocolVersion":   1,
				"agentCapabilities": map[string]any{"loadSession": true, "mcpCapabilities": map[string]any{"http": true}},
			}})
		case "session/new":
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{
				"sessionId": "agy-s1",
				"models":    map[string]any{"currentModelId": "gemini-4-neon-high"},
			}})
		case "session/load":
			var p struct {
				SessionID string `json:"sessionId"`
			}
			_ = json.Unmarshal(m.Params, &p)
			history, err := os.ReadFile(filepath.Join(dir, "history"))
			if p.SessionID != "agy-s1" || err != nil {
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "error": map[string]any{"code": -32002, "message": "Session not found"}})
				continue
			}
			for _, said := range strings.Split(strings.TrimSpace(string(history)), "\n") {
				update(map[string]any{"sessionUpdate": "user_message_chunk", "content": map[string]any{"type": "text", "text": said}})
				chunk("Noted: " + said)
			}
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{
				"sessionId": "agy-s1",
				"models":    map[string]any{"currentModelId": "gemini-4-neon-high"},
			}})
		case "session/set_model":
			var p struct {
				ModelID string `json:"modelId"`
			}
			_ = json.Unmarshal(m.Params, &p)
			if mode == "hold-set-model" {
				// Signal the test that session/set_model is in flight, then wait
				// until the test releases it after sending a poke.
				_ = os.WriteFile(filepath.Join(dir, "in-set-model"), nil, 0o644)
				for i := 0; i < 200; i++ {
					if _, err := os.Stat(filepath.Join(dir, "release-set-model")); err == nil {
						break
					}
					time.Sleep(10 * time.Millisecond)
				}
			}
			if p.ModelID == "no-such-model" {
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "error": map[string]any{"code": -32602, "message": "Unknown model ID: no-such-model"}})
				continue
			}
			chosenModel = p.ModelID
			emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{}})
		case "session/prompt":
			var p struct {
				Prompt []struct {
					Text string `json:"text"`
				} `json:"prompt"`
			}
			_ = json.Unmarshal(m.Params, &p)
			said := ""
			if len(p.Prompt) > 0 {
				said = p.Prompt[0].Text
			}
			switch {
			case mode == "session":
				history, _ := os.ReadFile(filepath.Join(dir, "history"))
				_ = os.WriteFile(filepath.Join(dir, "history"), append(history, []byte(said+"\n")...), 0o644)
				chunk(strings.TrimSpace("I remember [" + chosenModel + "]: " + strings.Join(strings.Split(strings.TrimSpace(string(history)), "\n"), " | ")))
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			case mode == "poke" && firstPrompt == nil:
				// Tool call running when poke arrives: agy finishes first prompt
				// and folds the poke into the completed tool call's reply.
				firstPrompt = m.ID
				update(map[string]any{"sessionUpdate": "tool_call", "toolCallId": "c1", "name": "run_command", "title": "sleep 8 && echo first-done", "kind": "execute", "status": "in_progress"})
				_ = os.WriteFile(filepath.Join(dir, "waiting"), nil, 0o644)
			case mode == "poke":
				emit(map[string]any{"jsonrpc": "2.0", "id": firstPrompt, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
				update(map[string]any{"sessionUpdate": "tool_call_update", "toolCallId": "c1", "status": "completed"})
				chunk("first-done, " + said)
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			case mode == "hold-set-model":
				chunk("Prompt: " + said)
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			default:
				chunk("Hello from Antigravity (" + chosenModel + ")")
				emit(map[string]any{"jsonrpc": "2.0", "id": m.ID, "result": map[string]any{"stopReason": "end_turn", "usage": usage}})
			}
		}
	}
	return 0
}

func stubAgy(t *testing.T, w *jobWorld, mode string) string {
	t.Helper()
	return stubAgyIn(t, w, mode, t.TempDir())
}

func stubAgyIn(t *testing.T, w *jobWorld, mode, dir string) string {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	w.stub(t, "agy", fmt.Sprintf(`#!/bin/sh
if [ "$1" = --version ]; then echo '1.5.27'; exit 0; fi
if [ "$1" = usage ]; then echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}'; exit 0; fi
if [ "$1" = models ]; then printf 'gemini-4-neon-high\tGemini 4 Neon (High)\n'; exit 0; fi
BAY_FAKE_AGY=%s BAY_FAKE_DIR=%s exec %s "$@"
`, mode, dir, exe))
	return dir
}

func agySpec(w *jobWorld, overrides map[string]any) []byte {
	m := map[string]any{"agent": "antigravity"}
	for k, v := range overrides {
		m[k] = v
	}
	return w.agentSpec(m)
}

func TestAntigravityJob(t *testing.T) {
	t.Run("drives agy over ACP with session/set_model, HTTP MCP key redaction, cached token folding, and no copilot MCP note", func(t *testing.T) {
		w := newCopilotWorld(t)
		// Plant a Copilot mcp-config.json to prove Antigravity ignores it.
		home := w.acts.jobs.runner.copilotHome("")
		_ = os.WriteFile(filepath.Join(home, "mcp-config.json"), []byte(`{"mcpServers":{"playwright":{}}}`), 0o644)
		dir := stubAgy(t, w, "reply")

		rec := w.run("job-agy", agySpec(w, map[string]any{"model": "gemini-4-neon-high"}))
		last := rec.last()
		if last.Status != "done" || last.Result != "Hello from Antigravity (gemini-4-neon-high)" || last.ExitCode == nil || *last.ExitCode != 0 {
			t.Fatalf("ack = %+v", last)
		}
		// 2561 input + 8192 cachedRead = 10753; output 29 (thoughtTokens already inside); total = 10782.
		if last.Totals == nil || last.Totals.InputTokens == nil || *last.Totals.InputTokens != 10753 || *last.Totals.OutputTokens != 29 {
			t.Fatalf("totals = %+v", last.Totals)
		}
		args, _ := os.ReadFile(filepath.Join(dir, "args"))
		if string(args) != "acp\n--dangerously-skip-permissions\n--disable-telemetry" {
			t.Fatalf("args = %q", args)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		lines := strings.Split(strings.TrimSpace(string(stdin)), "\n")
		if len(lines) != 4 ||
			!strings.Contains(lines[0], `"method":"initialize"`) ||
			!strings.Contains(lines[1], `"method":"session/new"`) ||
			!strings.Contains(lines[1], `"value":"Bearer lore_job_0123456789abcdef"`) ||
			!strings.Contains(lines[2], `"method":"session/set_model"`) ||
			!strings.Contains(lines[2], `"modelId":"gemini-4-neon-high"`) ||
			!strings.Contains(lines[3], `"method":"session/prompt"`) {
			t.Fatalf("Bay wrote:\n%s", stdin)
		}
		log := w.frames.text("stdout") + w.frames.text("stderr")
		if strings.Contains(log, "lore_job_0123456789abcdef") {
			t.Fatalf("job key leaked to log: %s", log)
		}
		if !strings.Contains(log, `"Bearer <redacted>"`) {
			t.Fatalf("expected redacted header in log: %s", log)
		}
		if strings.Contains(log, "Copilot MCP servers") {
			t.Fatalf("Antigravity job logged Copilot MCP servers: %s", log)
		}
	})

	t.Run("unknown model in session/set_model fails the job with the agent's error", func(t *testing.T) {
		w := newJobWorld(t)
		stubAgy(t, w, "reply")
		last := w.run("job-agy-badmodel", agySpec(w, map[string]any{"model": "no-such-model"})).last()
		if last.Status != "failed" || !strings.Contains(last.Reason, "Unknown model ID: no-such-model") {
			t.Fatalf("ack = %+v", last)
		}
	})

	t.Run("pokes arriving while session/set_model is in flight stay queued until model is set", func(t *testing.T) {
		w := newJobWorld(t)
		dir := stubAgy(t, w, "hold-set-model")
		done := make(chan *ackRecorder)
		go func() {
			done <- w.run("job-agy-hold", agySpec(w, map[string]any{"model": "gemini-4-neon-low", "timeoutSeconds": 3600}))
		}()
		waitFor(t, func() bool { _, err := os.Stat(filepath.Join(dir, "in-set-model")); return err == nil })
		poke := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-hold", Kind: "job-message", JobCommandID: "job-agy-hold", Message: "Follow up"}, poke.send)
		if last := poke.last(); last.Status != "done" {
			t.Fatalf("poke ack = %+v", last)
		}
		_ = os.WriteFile(filepath.Join(dir, "release-set-model"), nil, 0o644)
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" || last.Result != "Prompt: Follow up" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("job did not finish")
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		lines := strings.Split(strings.TrimSpace(string(stdin)), "\n")
		if len(lines) != 5 || !strings.Contains(lines[2], `"method":"session/set_model"`) ||
			!strings.Contains(lines[3], `"text":"Triage the inbox."`) ||
			!strings.Contains(lines[4], `"text":"Follow up"`) {
			t.Fatalf("wrong ACP message order:\n%s", stdin)
		}
	})

	t.Run("mid-turn poke sends a second session/prompt and finishes with the poked reply", func(t *testing.T) {
		w := newJobWorld(t)
		dir := stubAgy(t, w, "poke")
		done := make(chan *ackRecorder)
		go func() { done <- w.run("job-agy-poke", agySpec(w, map[string]any{"timeoutSeconds": 3600})) }()
		waitFor(t, func() bool { _, err := os.Stat(filepath.Join(dir, "waiting")); return err == nil })
		poke := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "poke-agy", Kind: "job-message", JobCommandID: "job-agy-poke", Message: "BANANA"}, poke.send)
		if last := poke.last(); last.Status != "done" {
			t.Fatalf("poke ack = %+v", last)
		}
		select {
		case rec := <-done:
			if last := rec.last(); last.Status != "done" || last.Result != "first-done, BANANA" {
				t.Fatalf("run ack = %+v", last)
			}
		case <-time.After(10 * time.Second):
			t.Fatal("poked job did not end")
		}
	})

	t.Run("resumes recorded sessions via session/load + session/set_model and prunes old ACP records with matching copilot state", func(t *testing.T) {
		w := newCopilotWorld(t)
		dir := t.TempDir()
		const session = "3b6f8c1e-1d2a-4f3b-9c4d-5e6f7a8b9c0d"
		// Plant an expired ACP session record and a matching Copilot state dir:
		// because acp-sessions is shared across ACP agents, pruning the record
		// cleans its matching Copilot session-state too so !switchUser never
		// orphans it.
		oldRec := &acpSession{file: acpSessions(w.f.root, "acme", "old-session")}
		_ = oldRec.record("s-old")
		oldRec.touch(time.Now().Add(-40 * 24 * time.Hour))
		copilotState := filepath.Join(w.acts.jobs.runner.copilotHome(""), "session-state", "s-old")
		_ = os.MkdirAll(copilotState, 0o700)

		stubAgyIn(t, w, "session", dir)
		first := w.run("job-agy-s1", agySpec(w, map[string]any{
			"model": "gemini-4-neon-low", "prompt": "Code word ALBATROSS",
			"session": map[string]any{"id": session},
		})).last()
		if first.Status != "done" || first.Result != "I remember [gemini-4-neon-low]:" {
			t.Fatalf("first = %+v", first)
		}
		if exists(oldRec.file) {
			t.Fatal("expired ACP session record was not pruned")
		}
		if exists(copilotState) {
			t.Fatal("expired Copilot session-state directory was orphaned")
		}
		_ = os.Remove(filepath.Join(dir, "stdin.jsonl"))
		second := w.run("job-agy-s2", agySpec(w, map[string]any{
			"model": "gemini-4-neon-high", "prompt": "What was the code word?",
			"session": map[string]any{"id": session, "resume": true},
		})).last()
		if second.Status != "done" || second.Result != "I remember [gemini-4-neon-high]: Code word ALBATROSS" {
			t.Fatalf("second = %+v", second)
		}
		stdin, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		lines := strings.Split(strings.TrimSpace(string(stdin)), "\n")
		if len(lines) != 4 || !strings.Contains(lines[1], `"method":"session/load"`) ||
			!strings.Contains(lines[2], `"method":"session/set_model"`) ||
			!strings.Contains(lines[2], `"modelId":"gemini-4-neon-high"`) {
			t.Fatalf("resume stdin =\n%s", stdin)
		}
	})
}

func TestAntigravitySpecRefusals(t *testing.T) {
	sink := "https://lore.example.app"
	base := func(over map[string]any) []byte {
		m := map[string]any{
			"kind": "agent", "agent": "antigravity", "project": "acme", "workspace": "triage",
			"key": "lore_job_0123456789abcdef", "mcpUrl": sink + "/mcp", "prompt": "Triage.", "timeoutSeconds": 60,
		}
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
	if _, err := parseJobSpec(base(nil), sink); err != nil {
		t.Fatalf("valid antigravity spec refused: %v", err)
	}
	if _, err := parseJobSpec(base(map[string]any{
		"agentAccount": map[string]any{"env": "CLAUDE_CODE_OAUTH_TOKEN", "value": "sk-ant-oat01-0123456789abcdef"},
	}), sink); err == nil || !strings.Contains(err.Error(), "antigravity takes no agent account: it signs in on the host") {
		t.Fatalf("expected host-auth error, got %v", err)
	}
	if _, err := parseJobSpec(base(map[string]any{
		"kind": "check", "project": nil, "workspace": nil, "key": nil, "mcpUrl": nil, "prompt": nil,
	}), sink); err == nil || !strings.Contains(err.Error(), "antigravity runs no check") {
		t.Fatalf("expected check refusal, got %v", err)
	}
}

func TestAntigravityResultFixtures(t *testing.T) {
	read := func(t *testing.T, file string) *acpResult {
		t.Helper()
		raw, err := os.ReadFile(filepath.Join("testdata", "antigravity-acp", file))
		if err != nil {
			t.Fatal(err)
		}
		r := &acpResult{}
		s := newResultScanner(r)
		s.Write(raw)
		return r
	}

	t.Run("reply fixture folds cachedReadTokens into InputTokens without double-counting thoughtTokens", func(t *testing.T) {
		r := read(t, "reply.jsonl")
		reply, isError, ok := r.Final()
		if !ok || isError || reply != "OK" {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
		totals, counted := r.Totals()
		if !counted || *totals.InputTokens != 10753 || *totals.OutputTokens != 29 {
			t.Fatalf("totals = %+v", totals)
		}
	})

	t.Run("midturn poke fixture keeps the poked reply and last turn usage", func(t *testing.T) {
		r := read(t, "midturn.jsonl")
		reply, isError, ok := r.Final()
		if !ok || isError || !strings.Contains(reply, "first-done") || !strings.HasSuffix(reply, "BANANA") {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
		totals, counted := r.Totals()
		if !counted || *totals.InputTokens != 10980 || *totals.OutputTokens != 64 {
			t.Fatalf("totals = %+v", totals)
		}
	})

	t.Run("badmodel fixture produces an error result", func(t *testing.T) {
		reply, isError, ok := read(t, "badmodel.jsonl").Final()
		if !ok || !isError || reply != "Unknown model ID: no-such-model" {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
	})

	t.Run("resume fixture drops replayed messages and keeps the new turn reply", func(t *testing.T) {
		r := read(t, "resume.jsonl")
		reply, isError, ok := r.Final()
		if !ok || isError || reply != "ALBATROSS" {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
		totals, counted := r.Totals()
		if !counted || *totals.InputTokens != 10997 || *totals.OutputTokens != 40 {
			t.Fatalf("totals = %+v", totals)
		}
	})

	t.Run("RESOURCE_EXHAUSTED error is normalized with quota_exceeded prefix", func(t *testing.T) {
		r := &acpResult{}
		r.Line([]byte(`{"jsonrpc":"2.0","id":4,"error":{"code":-32000,"message":"RESOURCE_EXHAUSTED: 5-hour limit reached"}}`))
		if reply, isError, ok := r.Final(); !ok || !isError || !strings.HasPrefix(reply, "quota_exceeded: ") {
			t.Fatalf("final = %q %v %v", reply, isError, ok)
		}
	})
}

func TestAntigravityAndClaudeProbes(t *testing.T) {
	t.Run("parses agy usage --json (5h before weekly) and agy models TSV", func(t *testing.T) {
		rawUsage := `{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.906,"reset_time":"2026-12-16T21:03:54Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.64,"reset_time":"2026-12-10T02:03:54Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","window":"weekly","remaining_fraction":1},{"id":"3p-5h","window":"5h","remaining_fraction":0.75}]}]}}}`
		p := parseAgyUsage(rawUsage, "", 0)
		if p.SignedIn == nil || !*p.SignedIn {
			t.Fatalf("signedIn = %v", p.SignedIn)
		}
		if len(p.Quota) != 4 {
			t.Fatalf("quota len = %d: %+v", len(p.Quota), p.Quota)
		}
		if p.Quota[0].Label != "5h" || p.Quota[0].Group != "Gemini Models" || p.Quota[0].UsedPercent != 36 || p.Quota[0].ResetsAt != "2026-12-10T02:03:54Z" {
			t.Fatalf("quota[0] = %+v", p.Quota[0])
		}
		if p.Quota[1].Label != "weekly" || p.Quota[1].UsedPercent != 9 {
			t.Fatalf("quota[1] = %+v", p.Quota[1])
		}
		if p.Quota[2].Label != "5h" || p.Quota[2].Group != "Claude and GPT models" || p.Quota[2].UsedPercent != 25 {
			t.Fatalf("quota[2] = %+v", p.Quota[2])
		}

		// Signed out vs unknown
		out := parseAgyUsage("", "Error: not logged in. Run agy acp --login", 1)
		if out.SignedIn == nil || *out.SignedIn {
			t.Fatalf("signed out probe = %+v", out)
		}
		unknown := parseAgyUsage("", "dial tcp: i/o timeout", 1)
		if unknown.SignedIn != nil {
			t.Fatalf("network error should be unknown, got %+v", unknown)
		}

		// agy models TSV parsing: keeps valid lines, ignores spinner/malformed/duplicates
		models := parseAgyModels("Fetching...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-neon-high\tDuplicate\n-bad-flag\tIgnored\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\n")
		if len(models) != 2 || models[0].ID != "gemini-4-neon-high" || models[0].Label != "Gemini 4 Neon (High)" || models[1].ID != "claude-opus-5-5-high" {
			t.Fatalf("models = %+v", models)
		}
	})

	t.Run("inventory populates antigravity quota and models, and leaves models empty if agy models fails", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "agy", `#!/bin/sh
if [ "$1" = --version ]; then echo '1.5.27'; exit 0; fi
if [ "$1" = usage ]; then echo '{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[{"window":"5h","remaining_fraction":0.8,"reset_time":"2026-12-10T05:00:00Z"}]}]}}}'; exit 0; fi
if [ "$1" = models ]; then exit 1; fi
`)
		u, _ := w.acts.jobs.runner.jobsUser()
		var agy connector.InventoryTool
		for _, tool := range w.acts.jobs.runner.tools(context.Background(), u) {
			if tool.Name == "antigravity" {
				agy = tool
			}
		}
		if !agy.Found || agy.SignedIn == nil || !*agy.SignedIn || len(agy.Quota) != 1 || agy.Quota[0].UsedPercent != 20 || len(agy.Models) != 0 {
			t.Fatalf("agy tool = %+v", agy)
		}
	})

	t.Run("requireSignedIn fails fast for signed-out host-login runs on antigravity and claude, omitting sudo -iu when !switchUser", func(t *testing.T) {
		w := newJobWorld(t)
		w.stub(t, "agy", `#!/bin/sh
if [ "$1" = usage ]; then echo 'Not logged in' >&2; exit 1; fi
touch "`+w.bin+`/agy-ran"
`)
		w.stub(t, "claude", `#!/bin/sh
if [ "$1" = auth ]; then echo '{"loggedIn":false}'; exit 0; fi
touch "`+w.bin+`/claude-ran"
`)
		// Desktop / macOS mode (!switchUser): omits sudo -iu
		w.acts.jobs.runner.switchUser = false
		if last := w.run("job-agy-out-self", agySpec(w, nil)).last(); last.Status != "failed" ||
			!strings.Contains(last.Reason, "antigravity CLI is signed out: agy acp --login") ||
			strings.Contains(last.Reason, "sudo -iu") {
			t.Fatalf("agy !switchUser ack = %+v", last)
		}
		if last := w.run("job-claude-out-self", w.agentSpec(nil)).last(); last.Status != "failed" ||
			!strings.Contains(last.Reason, "claude CLI is signed out: claude auth login") ||
			strings.Contains(last.Reason, "sudo -iu") {
			t.Fatalf("claude !switchUser ack = %+v", last)
		}
		if fileExists(w.bin+"/agy-ran") || fileExists(w.bin+"/claude-ran") {
			t.Fatal("signed-out agent CLI was executed")
		}

		// Server mode (switchUser): includes sudo -iu <user>
		u, _ := w.acts.jobs.runner.jobsUser()
		w.acts.jobs.runner.switchUser = true
		w.acts.jobs.runner.selfUID = -1
		if err := w.acts.jobs.runner.requireSignedIn(context.Background(), u, jobSpec{Kind: jobKindAgent, Agent: "antigravity"}); err == nil ||
			!strings.Contains(err.Error(), "sudo -iu "+u.Username+" agy acp --login") {
			t.Fatalf("agy switchUser err = %v", err)
		}
	})

	t.Run("doctor and setup handle host-only vs dual agent sign-ins and switchUser", func(t *testing.T) {
		yes, no := true, false
		tools := []connector.InventoryTool{
			{Name: "antigravity", Kind: "agent", Found: true, Version: "1.5.27", SignedIn: &yes, Quota: []connector.ToolQuota{{Label: "5h", Group: "Gemini Models", UsedPercent: 36}, {Label: "weekly", Group: "Gemini Models", UsedPercent: 9}}},
			{Name: "claude", Kind: "agent", Found: true, Version: "2.1.332", SignedIn: &yes, Account: "ops@example.com"},
			{Name: "copilot", Kind: "agent", Found: true, Version: "1.0.117"},
			{Name: "git", Kind: "tool", Found: true, Version: "2.43.0"},
		}
		checks := toolChecksFor(tools, "alice", false)
		byName := map[string]check{}
		for _, c := range checks {
			byName[c.Name] = c
		}
		if !byName["antigravity"].OK || !strings.Contains(byName["antigravity"].Detail, "signed in (5h: 36% used, weekly: 9% used)") {
			t.Fatalf("antigravity signed in check = %+v", byName["antigravity"])
		}
		if !byName["claude"].OK || !strings.Contains(byName["claude"].Detail, "signed in as ops@example.com (project agent accounts override when selected)") {
			t.Fatalf("claude signed in check = %+v", byName["claude"])
		}

		// Antigravity signed out alone: not ready, no sudo bay jobs setup, no sudo -iu on !switchUser
		signedOutOnly := []connector.InventoryTool{
			{Name: "antigravity", Kind: "agent", Found: true, Version: "1.5.27", SignedIn: &no},
			{Name: "git", Kind: "tool", Found: true, Version: "2.43.0"},
		}
		checks = toolChecksFor(signedOutOnly, "alice", false)
		if checks[0].OK || !checks[0].Warn || checks[0].Detail != "1.5.27 (agent CLI), signed out: agy acp --login" {
			t.Fatalf("antigravity signed out (!switchUser) = %+v", checks[0])
		}
		if checks[len(checks)-1].Name != "agent jobs" ||
			checks[len(checks)-1].Detail != "antigravity is installed for alice but signed out: agy acp --login" {
			t.Fatalf("expected signed-out agent jobs warning (!switchUser): %+v", checks[len(checks)-1])
		}
		if got := setupBlocking(signedOutOnly); strings.Join(got, ",") != "antigravity signed out" {
			t.Fatalf("setupBlocking = %v", got)
		}
		if got := setupLogins(signedOutOnly); len(got) != 0 {
			t.Fatalf("setupLogins should not include antigravity: %+v", got)
		}
		// With switchUser=true, doctor includes sudo -iu <user> but still no sudo bay jobs setup
		checksRoot := toolChecksFor(signedOutOnly, "bay-agent", true)
		if checksRoot[0].Detail != "1.5.27 (agent CLI), signed out: sudo -iu bay-agent agy acp --login" {
			t.Fatalf("antigravity signed out (switchUser) = %+v", checksRoot[0])
		}
		if checksRoot[len(checksRoot)-1].Name != "agent jobs" ||
			checksRoot[len(checksRoot)-1].Detail != "antigravity is installed for bay-agent but signed out: sudo -iu bay-agent agy acp --login" {
			t.Fatalf("expected signed-out agent jobs warning (switchUser): %+v", checksRoot[len(checksRoot)-1])
		}
		// When no agent CLI is found under !switchUser, doctor recommends bay jobs setup without sudo
		noneFound := []connector.InventoryTool{{Name: "antigravity", Kind: "agent"}, {Name: "git", Kind: "tool", Found: true, Version: "2.43.0"}}
		checksNone := toolChecksFor(noneFound, "alice", false)
		if checksNone[len(checksNone)-1].Name != "agent jobs" ||
			!strings.Contains(checksNone[len(checksNone)-1].Detail, "(bay jobs setup says how to install one)") {
			t.Fatalf("expected no-sudo agent jobs hint (!switchUser): %+v", checksNone[len(checksNone)-1])
		}
		// With claude also installed (even signed out locally), host is ready
		withClaude := append(signedOutOnly, connector.InventoryTool{Name: "claude", Kind: "agent", Found: true, Version: "2.1.332", SignedIn: &no})
		if got := setupBlocking(withClaude); len(got) != 0 {
			t.Fatalf("setupBlocking with claude = %v", got)
		}
		// setupMissing lists antigravity install command when no agent CLI is found
		missing := setupMissingFor([]connector.InventoryTool{{Name: "antigravity", Kind: "agent"}, {Name: "git", Found: true}}, "alice", false)
		if !strings.Contains(strings.Join(missing, "\n"), "https://antigravity.google/cli/install.sh") || !strings.Contains(strings.Join(missing, "\n"), "agy acp --login") {
			t.Fatalf("setupMissingFor = %q", missing)
		}
	})
}
