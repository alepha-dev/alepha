package main

import (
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

func setMaxChatJobs(t *testing.T, w *jobWorld, n int) {
	t.Helper()
	cfg, err := loadJobsConfig(w.f.root)
	if err != nil {
		t.Fatal(err)
	}
	cfg.MaxChatJobs = n
	if err := saveJobsConfig(w.f.root, cfg); err != nil {
		t.Fatal(err)
	}
}

func TestChatLaneConfigAndLimits(t *testing.T) {
	t.Run("the chat lane is 4 wide by default, and --max-chat-jobs sets it", func(t *testing.T) {
		if got := (jobsConfig{}).chatJobsLimit(); got != 4 {
			t.Fatalf("default chat limit = %d, want 4", got)
		}
		if got := (jobsConfig{MaxChatJobs: 6}).chatJobsLimit(); got != 6 {
			t.Fatalf("chat limit = %d, want 6", got)
		}
		w := newJobWorld(t)
		if err := cmdConfigJobs([]string{"--root", w.f.root, "--max-chat-jobs", "6"}); err != nil {
			t.Fatal(err)
		}
		if cfg, _ := loadJobsConfig(w.f.root); cfg.MaxChatJobs != 6 {
			t.Fatalf("config = %+v", cfg)
		}
		for _, raw := range []string{"0", "17", "many"} {
			if err := cmdConfigJobs([]string{"--root", w.f.root, "--max-chat-jobs", raw}); err == nil {
				t.Errorf("--max-chat-jobs %s was accepted", raw)
			}
		}
	})

	t.Run("jobs-limits sets maxChatJobs and inventory reports it", func(t *testing.T) {
		w := newJobWorld(t)
		rec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "lim-chat-1", Kind: "jobs-limits", MaxChatJobs: 6}, rec.send)
		if last := rec.last(); last.Status != "done" || !strings.Contains(last.Reason, "6 chat") {
			t.Fatalf("ack = %+v", last)
		}
		inv := w.acts.jobs.inventory(context.Background())
		if inv == nil || inv.MaxChatJobs != 6 {
			t.Fatalf("inventory = %+v, want MaxChatJobs=6", inv)
		}
		bad := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{ID: "lim-chat-bad", Kind: "jobs-limits", MaxChatJobs: maxJobsCeiling + 1}, bad.send)
		if bad.last().Status != "failed" {
			t.Fatalf("out-of-range maxChatJobs ack = %+v, want failed", bad.last())
		}
	})
}

func TestChatLaneSpecValidation(t *testing.T) {
	sink := "https://lore.example.com"
	base := func(over map[string]any) []byte {
		spec := map[string]any{
			"kind":           "agent",
			"agent":          "claude",
			"project":        "acme",
			"workspace":      "chat-11111111-1111-4111-8111-111111111111",
			"key":            "lk_job_1234567890abcdef",
			"mcpUrl":         sink + "/mcp",
			"prompt":         "hello",
			"timeoutSeconds": 600,
			"lane":           "chat",
			"session":        map[string]any{"id": "11111111-1111-4111-8111-111111111111"},
		}
		for k, v := range over {
			if v == nil {
				delete(spec, k)
			} else {
				spec[k] = v
			}
		}
		raw, _ := json.Marshal(spec)
		return raw
	}

	t.Run("accepts a valid chat spec and enables Claude partial messages", func(t *testing.T) {
		spec, err := parseJobSpec(base(nil), sink)
		if err != nil {
			t.Fatalf("valid chat spec refused: %v", err)
		}
		if spec.lane() != jobLaneChat {
			t.Fatalf("lane = %q, want chat", spec.lane())
		}
		run := agentRunOf(spec)
		if !run.PartialMessages || !run.Input {
			t.Fatalf("run = %+v, want Input=true PartialMessages=true", run)
		}
		args := agentAdapters["claude"].Args(run)
		if !slices.Contains(args, "--include-partial-messages") {
			t.Fatalf("claude args = %v, want --include-partial-messages", args)
		}
	})

	t.Run("refuses write source, json output, missing session, and non-messaging adapters", func(t *testing.T) {
		cases := []struct {
			name string
			over map[string]any
			want string
		}{
			{"write source", map[string]any{"source": map[string]any{"mode": "write", "repository": "https://github.com/acme/app.git", "branch": "lore/q1"}}, "write source"},
			{"json output", map[string]any{"output": "json"}, "not json"},
			{"missing session", map[string]any{"session": nil}, "session"},
		}
		for _, tc := range cases {
			if _, err := parseJobSpec(base(tc.over), sink); err == nil || !strings.Contains(err.Error(), tc.want) {
				t.Errorf("%s: err = %v, want containing %q", tc.name, err, tc.want)
			}
		}

		// Register a temporary adapter without Messages to prove the refusal.
		agentAdapters["nomsg"] = agentAdapter{Name: "nomsg", Binary: "nomsg", Sessions: true, Messages: false}
		t.Cleanup(func() { delete(agentAdapters, "nomsg") })
		if _, err := parseJobSpec(base(map[string]any{"agent": "nomsg"}), sink); err == nil || !strings.Contains(err.Error(), "stdin messages") {
			t.Fatalf("non-messaging adapter err = %v, want stdin messages refusal", err)
		}
	})
}

func TestChatLaneConcurrencyAndPersistence(t *testing.T) {
	t.Run("chat runs independently of full write and read lanes, and busy names --max-chat-jobs", func(t *testing.T) {
		origin := originRepo(t)
		w := newJobWorld(t)
		setMaxJobs(t, w, 1)
		setMaxReadJobs(t, w, 1)
		setMaxChatJobs(t, w, 1)

		// Stub claude: write & read jobs block until go-wr exists; chat job
		// blocks until go-chat exists, then prints result and exits.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
case "$PWD" in
  */chat-*)
    read -r line
    echo '{"type":"result","is_error":false,"result":"hi"}'
    while [ ! -f "`+w.bin+`/go-chat" ]; do sleep 0.02; done
    ;;
  *)
    while [ ! -f "`+w.bin+`/go-wr" ]; do sleep 0.02; done
    ;;
esac
`)
		doneW := make(chan connector.Ack, 1)
		doneR := make(chan connector.Ack, 1)
		doneC := make(chan connector.Ack, 1)
		go func() {
			doneW <- w.run("job-w", writeSpec(w, origin, "q1", "lore/q1")).last()
		}()
		go func() {
			doneR <- w.run("job-r", w.agentSpec(map[string]any{
				"workspace":      "read1",
				"timeoutSeconds": 3600,
				"source":         map[string]any{"mode": "read", "repository": origin},
			})).last()
		}()
		waitFor(t, func() bool {
			return strings.Contains(w.frames.textOf("job-w", "stderr"), "agent claude started") &&
				strings.Contains(w.frames.textOf("job-r", "stderr"), "agent claude started")
		})

		chatSpec := func(ws, sid string) []byte {
			return w.agentSpec(map[string]any{
				"workspace":      ws,
				"lane":           "chat",
				"session":        map[string]any{"id": sid},
				"timeoutSeconds": 3600,
			})
		}
		go func() {
			doneC <- w.run("job-c1", chatSpec("chat-11111111-1111-4111-8111-111111111111", "11111111-1111-4111-8111-111111111111")).last()
		}()
		waitFor(t, func() bool {
			return strings.Contains(w.frames.textOf("job-c1", "stderr"), "agent claude started")
		})

		// Second chat job past maxChatJobs=1 is busy and names --max-chat-jobs.
		busy := w.run("job-c2", chatSpec("chat-22222222-2222-4222-8222-222222222222", "22222222-2222-4222-8222-222222222222")).last()
		if busy.Status != "failed" || busy.Step != stepBusy || !strings.Contains(busy.Reason, "--max-chat-jobs") {
			t.Fatalf("second chat job ack = %+v, want busy naming --max-chat-jobs", busy)
		}

		w.stub(t, "go-chat", "")
		w.stub(t, "go-wr", "")
		if ack := <-doneC; ack.Status != "done" {
			t.Fatalf("chat job ack = %+v, want done", ack)
		}
		if ack := <-doneW; ack.Status != "done" {
			t.Fatalf("write job ack = %+v, want done", ack)
		}
		if ack := <-doneR; ack.Status != "done" {
			t.Fatalf("read job ack = %+v, want done", ack)
		}
	})

	t.Run("claude chat session keeps stdin open across turns and closes cleanly on between-turn idle without poking", func(t *testing.T) {
		w := newJobWorld(t)
		oldSecond := jobSecond
		// 180 * 8ms = 1440ms between-turn idle window; 60 * 8ms = 480ms hang guard
		// proves the hang guard is paused between turns (never pokes during the wait).
		jobSecond = 8 * time.Millisecond
		t.Cleanup(func() { jobSecond = oldSecond })

		argsFile := filepath.Join(w.bin, "args.txt")
		turnsFile := filepath.Join(w.bin, "turns.txt")
		turn1Done := filepath.Join(w.bin, "turn1.done")
		turn2Done := filepath.Join(w.bin, "turn2.done")
		w.stub(t, "claude", fmt.Sprintf(`#!/bin/sh
[ "$1" = auth ] && exit 0
printf '%%s\n' "$@" > "%s"
n=0
while IFS= read -r line; do
  n=$((n + 1))
  printf '%%s\n' "$line" >> "%s"
  echo "$line"
  echo "{\"type\":\"result\",\"is_error\":false,\"result\":\"reply-$n\"}"
  if [ "$n" = 1 ]; then : > "%s"; fi
  if [ "$n" = 2 ]; then : > "%s"; fi
done
`, argsFile, turnsFile, turn1Done, turn2Done))

		spec := w.agentSpec(map[string]any{
			"workspace":      "chat-11111111-1111-4111-8111-111111111111",
			"lane":           "chat",
			"session":        map[string]any{"id": "11111111-1111-4111-8111-111111111111"},
			"prompt":         "turn one",
			"idleSeconds":    60,
			"timeoutSeconds": 3600,
		})
		done := make(chan connector.Ack, 1)
		go func() { done <- w.run("job-chat-claude", spec).last() }()

		waitFor(t, func() bool {
			_, err := os.Stat(turn1Done)
			return err == nil
		})

		// Wait longer than the 60-unit hang guard (480ms), still shorter than
		// the 180-unit between-turn idle window (1440ms), then send turn 2.
		time.Sleep(650 * time.Millisecond)
		msgRec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{
			ID: "msg-2", Kind: "job-message", JobCommandID: "job-chat-claude", Message: "turn two",
		}, msgRec.send)
		if msgRec.last().Status != "done" {
			t.Fatalf("second turn job-message ack = %+v, want done", msgRec.last())
		}

		waitFor(t, func() bool {
			_, err := os.Stat(turn2Done)
			return err == nil
		})

		// Now let the between-turn idle timer close stdin cleanly.
		ack := <-done
		if ack.Status != "done" || ack.ExitCode == nil || *ack.ExitCode != 0 {
			t.Fatalf("chat job ended as %+v, want done with exit 0", ack)
		}
		if ack.Result != "reply-2" {
			t.Fatalf("ack.Result = %q, want reply-2", ack.Result)
		}
		argsRaw, _ := os.ReadFile(argsFile)
		if !strings.Contains(string(argsRaw), "--include-partial-messages") {
			t.Fatalf("args = %q, want --include-partial-messages", string(argsRaw))
		}
		turnsRaw, _ := os.ReadFile(turnsFile)
		if strings.Contains(string(turnsRaw), "Bay: this job has written nothing") {
			t.Fatalf("hang poke was sent during between-turn idle: %s", string(turnsRaw))
		}
		lines := strings.Split(strings.TrimSpace(string(turnsRaw)), "\n")
		if len(lines) != 2 {
			t.Fatalf("received %d stdin turns, want 2: %s", len(lines), string(turnsRaw))
		}
	})

	t.Run("claude chat session hang guard still catches a stuck in-flight turn", func(t *testing.T) {
		w := newJobWorld(t)
		oldSecond := jobSecond
		jobSecond = 2 * time.Millisecond
		t.Cleanup(func() { jobSecond = oldSecond })

		// Reads prompt and hangs silently without printing result.
		w.stub(t, "claude", `#!/bin/sh
[ "$1" = auth ] && exit 0
read -r line
sleep 30
`)
		spec := w.agentSpec(map[string]any{
			"workspace":      "chat-33333333-3333-4333-8333-333333333333",
			"lane":           "chat",
			"session":        map[string]any{"id": "33333333-3333-4333-8333-333333333333"},
			"prompt":         "hang please",
			"idleSeconds":    60,
			"timeoutSeconds": 3600,
		})
		ack := w.run("job-chat-hang", spec).last()
		if ack.Status != connector.AckTimedOut || !strings.Contains(ack.Reason, "no output for") {
			t.Fatalf("stuck chat turn ack = %+v, want timed_out from hang guard", ack)
		}
	})

	t.Run("copilot ACP chat session keeps stdin open across turns and closes cleanly on between-turn idle", func(t *testing.T) {
		w := newJobWorld(t)
		oldSecond := jobSecond
		jobSecond = 8 * time.Millisecond
		t.Cleanup(func() { jobSecond = oldSecond })

		dir := stubCopilot(t, w, "session")
		spec := w.agentSpec(map[string]any{
			"agent":          "copilot",
			"workspace":      "chat-44444444-4444-4444-8444-444444444444",
			"lane":           "chat",
			"session":        map[string]any{"id": "44444444-4444-4444-8444-444444444444"},
			"prompt":         "first question",
			"idleSeconds":    60,
			"timeoutSeconds": 3600,
		})
		done := make(chan connector.Ack, 1)
		go func() { done <- w.run("job-chat-acp", spec).last() }()

		waitFor(t, func() bool {
			raw, err := os.ReadFile(filepath.Join(dir, "history"))
			return err == nil && strings.Contains(string(raw), "first question")
		})

		// Pause longer than the 60-unit hang guard (480ms), still under the
		// 180-unit between-turn idle (1440ms), then send turn 2.
		time.Sleep(650 * time.Millisecond)
		msgRec := &ackRecorder{}
		w.acts.Command(context.Background(), connector.Command{
			ID: "acp-msg-2", Kind: "job-message", JobCommandID: "job-chat-acp", Message: "second question",
		}, msgRec.send)
		if msgRec.last().Status != "done" {
			t.Fatalf("second ACP turn job-message ack = %+v, want done", msgRec.last())
		}

		ack := <-done
		if ack.Status != "done" || ack.ExitCode == nil || *ack.ExitCode != 0 {
			t.Fatalf("ACP chat job ended as %+v, want done with exit 0", ack)
		}
		if !strings.Contains(ack.Result, "first question") {
			t.Fatalf("ACP second turn result = %q, want memory of first question", ack.Result)
		}
		stdinRaw, _ := os.ReadFile(filepath.Join(dir, "stdin.jsonl"))
		if strings.Contains(string(stdinRaw), "Bay: this job has written nothing") {
			t.Fatalf("hang poke was sent during ACP between-turn idle: %s", string(stdinRaw))
		}
		if strings.Count(string(stdinRaw), `"session/prompt"`) != 2 {
			t.Fatalf("expected 2 session/prompt calls, got stdin:\n%s", string(stdinRaw))
		}
	})
}
