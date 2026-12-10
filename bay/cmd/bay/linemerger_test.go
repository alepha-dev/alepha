package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"strings"
	"testing"
	"time"
)

// copilotChunk is one streamed `session/update` chunk line, as Copilot sends it.
func copilotChunk(kind, text string) string {
	raw, _ := json.Marshal(map[string]any{"jsonrpc": "2.0", "method": "session/update", "params": map[string]any{
		"sessionId": "s-1", "update": map[string]any{"sessionUpdate": kind, "content": map[string]any{"type": "text", "text": text}}}})
	return string(raw) + "\n"
}

func copilotToolCall(id string) string {
	return `{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"tool_call","toolCallId":"` + id + `","title":"bash","status":"pending"}}}` + "\n"
}

// logLines splits the merged log into its lines, each checked to be JSON.
func logLines(t *testing.T, log string) []map[string]any {
	t.Helper()
	var out []map[string]any
	for _, line := range strings.Split(strings.TrimSuffix(log, "\n"), "\n") {
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err != nil {
			t.Fatalf("a log line is no JSON: %q", line)
		}
		out = append(out, m)
	}
	return out
}

func chunkText(m map[string]any) string {
	params, _ := m["params"].(map[string]any)
	update, _ := params["update"].(map[string]any)
	content, _ := update["content"].(map[string]any)
	text, _ := content["text"].(string)
	return text
}

func TestLineMerger(t *testing.T) {
	t.Run("a Copilot stream's chunks of one message are one log line (#Q4910)", func(t *testing.T) {
		// A turn as Copilot streams it: thinking and a reply a few words a
		// line, between tool calls, written to the pipe in odd pieces.
		var stream strings.Builder
		for call := range 3 {
			for i := range 40 {
				stream.WriteString(copilotChunk("agent_thought_chunk", fmt.Sprintf("think %d.%d ", call, i)))
			}
			for i := range 12 {
				stream.WriteString(copilotChunk("agent_message_chunk", fmt.Sprintf("say %d.%d ", call, i)))
			}
			stream.WriteString(copilotToolCall(fmt.Sprintf("t%d", call)))
		}
		stream.WriteString(`{"jsonrpc":"2.0","id":3,"result":{"stopReason":"end_turn"}}` + "\n")
		raw := []byte(stream.String())
		if n := bytes.Count(raw, []byte("\n")); n != 3*(40+12+1)+1 {
			t.Fatalf("the stream has %d lines", n)
		}
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		for len(raw) > 0 {
			n := min(37, len(raw))
			_, _ = m.Write(raw[:n])
			raw = raw[n:]
		}
		m.end()
		lines := logLines(t, out.String())
		// 3 × (one thought, one message, one tool call), and the response.
		if len(lines) != 10 {
			t.Fatalf("the log has %d lines: %s", len(lines), out.String())
		}
		if got := chunkText(lines[0]); !strings.HasPrefix(got, "think 0.0 think 0.1 ") || !strings.HasSuffix(got, "think 0.39 ") {
			t.Fatalf("thought = %q", got)
		}
		if got := chunkText(lines[1]); got != joined("say 0.", 12) {
			t.Fatalf("message = %q", got)
		}
		if lines[1]["method"] != "session/update" {
			t.Fatalf("merged line = %v", lines[1])
		}
	})

	t.Run("Bay's own line ends the held message and follows it", func(t *testing.T) {
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "a") + copilotChunk("agent_message_chunk", "b")))
		m.own([]byte(`{"jsonrpc":"2.0","id":9,"method":"session/prompt"}` + "\n"))
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "c")))
		m.end()
		lines := logLines(t, out.String())
		if len(lines) != 3 || chunkText(lines[0]) != "ab" || lines[1]["method"] != "session/prompt" || chunkText(lines[2]) != "c" {
			t.Fatalf("log = %s", out.String())
		}
	})

	t.Run("a cancelled turn's chunk stays a line of its own", func(t *testing.T) {
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "a") + copilotChunk("agent_message_chunk", acpCancelled+".") +
			copilotChunk("agent_message_chunk", "b")))
		m.end()
		lines := logLines(t, out.String())
		if len(lines) != 3 || chunkText(lines[1]) != acpCancelled+"." {
			t.Fatalf("log = %s", out.String())
		}
	})

	t.Run("a message held past chunkGroupAge is written, and goes on in a new line", func(t *testing.T) {
		var out bytes.Buffer
		at := time.Unix(0, 0)
		m := &lineMerger{w: &out, now: func() time.Time { return at }}
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "a") + copilotChunk("agent_message_chunk", "b")))
		at = at.Add(chunkGroupAge)
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "c")))
		if lines := logLines(t, out.String()); len(lines) != 1 || chunkText(lines[0]) != "ab" {
			t.Fatalf("log = %s", out.String())
		}
		m.end()
		if lines := logLines(t, out.String()); len(lines) != 2 || chunkText(lines[1]) != "c" {
			t.Fatalf("log = %s", out.String())
		}
	})

	t.Run("chunks of different messages, kinds or sessions are not merged", func(t *testing.T) {
		withID := func(id, text string) string {
			return `{"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s-1","update":{"sessionUpdate":"agent_message_chunk","messageId":"` +
				id + `","content":{"type":"text","text":"` + text + `"}}}}` + "\n"
		}
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		_, _ = m.Write([]byte(withID("m1", "a") + withID("m1", "b") + withID("m2", "c") + copilotChunk("agent_thought_chunk", "d")))
		m.end()
		lines := logLines(t, out.String())
		if len(lines) != 3 || chunkText(lines[0]) != "ab" || chunkText(lines[1]) != "c" || chunkText(lines[2]) != "d" {
			t.Fatalf("log = %s", out.String())
		}
	})

	t.Run("a line too long to hold passes through, Bay's lines waiting for its end", func(t *testing.T) {
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		long := bytes.Repeat([]byte("x"), partialLineMax+10)
		_, _ = m.Write(long)
		if out.Len() != len(long) {
			t.Fatalf("wrote %d of %d bytes", out.Len(), len(long))
		}
		m.own([]byte("own\n"))
		_, _ = m.Write([]byte("y\n"))
		m.end()
		if !strings.HasSuffix(out.String(), "xy\nown\n") {
			t.Fatalf("log ends %q", out.String()[out.Len()-20:])
		}
	})

	t.Run("a recorded Copilot turn keeps one line per message (#Q4910)", func(t *testing.T) {
		raw, err := os.ReadFile("testdata/copilot-acp/midturn.jsonl")
		if err != nil {
			t.Fatal(err)
		}
		var out bytes.Buffer
		m := &lineMerger{w: &out}
		for len(raw) > 0 {
			n := min(101, len(raw))
			_, _ = m.Write(raw[:n])
			raw = raw[n:]
		}
		m.end()
		lines := logLines(t, out.String())
		// 120 lines, 93 of them chunks of a handful of messages.
		if len(lines) >= 50 {
			t.Fatalf("the log kept %d lines", len(lines))
		}
		var thoughts int
		for _, line := range lines {
			params, _ := line["params"].(map[string]any)
			update, _ := params["update"].(map[string]any)
			if update["sessionUpdate"] == "agent_thought_chunk" {
				thoughts++
				if update["messageId"] == nil {
					t.Fatalf("a merged line lost its messageId: %v", update)
				}
			}
		}
		if thoughts == 0 || thoughts > 6 {
			t.Fatalf("%d thought lines", thoughts)
		}
	})

	t.Run("a chat session's chunks pass as they come", func(t *testing.T) {
		var out bytes.Buffer
		m := &lineMerger{w: &out, passChunks: true}
		_, _ = m.Write([]byte(copilotChunk("agent_message_chunk", "a") + copilotChunk("agent_message_chunk", "b")))
		if lines := logLines(t, out.String()); len(lines) != 2 {
			t.Fatalf("log = %s", out.String())
		}
	})
}

func joined(prefix string, n int) string {
	var b strings.Builder
	for i := range n {
		fmt.Fprintf(&b, "%s%d ", prefix, i)
	}
	return b.String()
}
