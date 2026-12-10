package main

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
jobLog is a job's output on its way to Lore: spooled to disk first, then sent
up the socket as batched `log` frames (#Q3983).

The disk is what lets a job outlive its link. The process writes into the
spool whatever the connection is doing; the streamer reads from where it last
sent, and while the socket is down it simply does not advance. After a
reconnect it goes back a few frames, since a frame written into a socket that
was already dying may never have been read, and Lore keeps only the bytes past
what it already holds (each frame says its offset).

Each stream is one file under `<root>/jobs/<id>/`, and `sent.json` records how
far each was sent, so a Bay restarted after the job ended still replays the
tail before it re-acks the job.

Bounded: a job's spool stops growing at jobLogCap, both streams together,
and the first frame sent past it says so. What the job prints after that is
not dropped (#Q4910): each stream keeps its latest jobTailKeep bytes or more
in memory, its tail, and the streamer sends them on at their true offsets,
with `head` naming where the stream's spooled part ends, so Lore holds a
whole run's start and its latest part, and a frame keeps arriving (and
`lastEventAt` moving) for as long as the job writes. A stretch of the tail
the streamer could not send before it was trimmed (the socket was down) is
skipped: the next frame starts later than the last one ended. The tail is
memory only: a Bay restarted mid-job replays the spool, not the tail.
*/
type jobLog struct {
	id  string
	dir string

	mu sync.Mutex
	// written and sent are byte counts per stream, the tail included.
	written map[string]int64
	// head is what each stream holds on disk: written, until the cap.
	head      map[string]int64
	tails     map[string]*logTail
	sent      map[string]int64
	truncated bool
	noted     bool
	// recent holds the start offsets of the last frames sent per stream, and
	// sentGen the connection they went out on: a new connection rewinds to
	// the oldest of them.
	recent  map[string][]int64
	sentGen uint64
	// redactors take the job's agent account out of each stream before it
	// is spooled (#Q4639); nil without one.
	redactors map[string]*streamRedactor
}

var jobStreams = []string{"stdout", "stderr"}

const (
	// jobLogCap is what one job may spool, both streams together.
	jobLogCap = 8 << 20
	// jobTailKeep is the least of a stream's latest output kept past the cap;
	// the tail is trimmed back to it once it holds twice as much.
	jobTailKeep = 1 << 20
	// jobFrameBytes is the most a frame carries.
	jobFrameBytes = 16 << 10
	// jobFlushEvery is how often the streamer sends what is pending.
	jobFlushEvery = 500 * time.Millisecond
	// jobRewindFrames is how many frames a reconnect sends again.
	jobRewindFrames = 8
	// jobFramesPerFlush bounds one flush, so a burst is spread over ticks.
	jobFramesPerFlush = 64
)

// jobLogDir is where a job's spool lives under the Bay root.
func jobLogDir(root, id string) string { return filepath.Join(root, "jobs", id) }

// openJobLog opens (or creates) a job's spool, reading back how far each
// stream was written and sent.
func openJobLog(root, id string) (*jobLog, error) {
	l := &jobLog{id: id, dir: jobLogDir(root, id),
		written: map[string]int64{}, head: map[string]int64{}, tails: map[string]*logTail{},
		sent: map[string]int64{}, recent: map[string][]int64{}}
	if err := os.MkdirAll(l.dir, 0o700); err != nil {
		return nil, err
	}
	for _, stream := range jobStreams {
		if info, err := os.Stat(l.path(stream)); err == nil {
			l.written[stream] = info.Size()
			l.head[stream] = info.Size()
		}
	}
	if raw, err := os.ReadFile(filepath.Join(l.dir, "sent.json")); err == nil {
		_ = json.Unmarshal(raw, &l.sent)
	}
	return l, nil
}

func (l *jobLog) path(stream string) string { return filepath.Join(l.dir, stream+".log") }

// writer is an io.Writer appending to one stream of the spool.
func (l *jobLog) writer(stream string) io.Writer { return jobLogWriter{l, stream} }

type jobLogWriter struct {
	l      *jobLog
	stream string
}

func (w jobLogWriter) Write(p []byte) (int, error) {
	w.l.append(w.stream, p)
	// Always the whole length: a pipe whose reader reports a short write
	// stalls the process, and a spool past its cap drops on purpose.
	return len(p), nil
}

func (l *jobLog) append(stream string, p []byte) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if r := l.redactors[stream]; r != nil {
		p = r.write(p)
	}
	l.spool(stream, p)
}

// redact makes every later write to the log leave secret out (#Q4639).
func (l *jobLog) redact(secret string) {
	if secret == "" {
		return
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.redactors = map[string]*streamRedactor{}
	for _, stream := range jobStreams {
		l.redactors[stream] = newStreamRedactor(secret)
	}
}

// endRedaction spools what the redactors held back, once the job's process
// wrote its last byte.
func (l *jobLog) endRedaction() {
	l.mu.Lock()
	defer l.mu.Unlock()
	for _, stream := range jobStreams {
		if r := l.redactors[stream]; r != nil {
			l.spool(stream, r.flush())
		}
	}
}

// spool appends to a stream's file, within the job's cap. Called with mu held.
func (l *jobLog) spool(stream string, p []byte) {
	if len(p) == 0 {
		return
	}
	total := l.head["stdout"] + l.head["stderr"]
	var past []byte
	if room := int64(jobLogCap) - total; int64(len(p)) > room {
		// Cut on a character: the spool's last frame must not end inside
		// one the tail completes.
		cut := len(completeRunes(p[:max(room, 0)]))
		past = p[cut:]
		p = p[:cut]
		l.truncated = true
	}
	if len(p) > 0 && l.tails[stream] == nil {
		f, err := os.OpenFile(l.path(stream), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o600)
		if err != nil {
			return
		}
		n, _ := f.Write(p)
		f.Close()
		l.written[stream] += int64(n)
		l.head[stream] += int64(n)
		if n < len(p) {
			return
		}
	} else if len(p) > 0 {
		// A stream already in its tail stays there: its file never grows
		// again, or its offsets would no longer be its bytes.
		past = append(p[:len(p):len(p)], past...)
	}
	if len(past) == 0 {
		return
	}
	t := l.tails[stream]
	if t == nil {
		t = &logTail{start: l.written[stream]}
		l.tails[stream] = t
	}
	t.buf = append(t.buf, past...)
	l.written[stream] += int64(len(past))
	t.trim(jobTailKeep)
}

/*
logTail is a stream's latest output past the spool's cap (#Q4910): `buf`
holds the stream's bytes from offset `start` on.
*/
type logTail struct {
	start int64
	buf   []byte
}

// trim keeps the last `keep` bytes or a little more once the tail holds
// twice that, from the start of a line when one begins within them, so
// Lore's copy of the tail starts on a whole line.
func (t *logTail) trim(keep int) {
	if len(t.buf) <= 2*keep {
		return
	}
	cut := len(t.buf) - keep
	if i := bytes.IndexByte(t.buf[cut:], '\n'); i >= 0 && i < keep-1 {
		cut += i + 1
	} else {
		// No line starts in it: at least never inside a character.
		for cut < len(t.buf) && !utf8.RuneStart(t.buf[cut]) {
			cut++
		}
	}
	t.buf = append([]byte(nil), t.buf[cut:]...)
	t.start += int64(cut)
}

// Note appends a line of Bay's own to stderr: what happened to the job that
// the job could not print itself (a refused clone, a timeout).
func (l *jobLog) Note(line string) { l.append("stderr", []byte("bay: "+line+"\n")) }

// Step notes a step of the run with its time (#Q4218), so a slow job's log
// says where its time went: workspace ready, agent started, agent exited.
func (l *jobLog) Step(what string) {
	l.Note(time.Now().UTC().Format("15:04:05.000") + " " + what)
}

/*
flush sends what is pending, up to jobFramesPerFlush frames, and reports
whether anything is still pending. `gen` is the current connection; `final`
sends a trailing partial character too (the job has ended, nothing will
complete it).
*/
func (l *jobLog) flush(send func(any) error, gen uint64, final bool) (pending bool) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if gen != l.sentGen {
		// A new socket: what went into the old one may be lost.
		for _, stream := range jobStreams {
			if r := l.recent[stream]; len(r) > 0 {
				l.sent[stream] = r[0]
			}
		}
		l.recent = map[string][]int64{}
		l.sentGen = gen
	}
	frames := 0
	for _, stream := range jobStreams {
		for l.sent[stream] < l.written[stream] && frames < jobFramesPerFlush {
			if t := l.tails[stream]; t != nil && l.sent[stream] >= l.head[stream] && l.sent[stream] < t.start {
				// Trimmed before it was sent: the frame after the gap
				// starts where the tail does.
				l.sent[stream] = t.start
			}
			chunk, err := l.read(stream, l.sent[stream], jobFrameBytes)
			if err != nil || len(chunk) == 0 {
				break
			}
			// The spool's end, once a tail follows it, never completes:
			// it is sent as it is.
			headEnd := l.tails[stream] != nil && l.sent[stream]+int64(len(chunk)) == l.head[stream]
			if !headEnd && (!final || int64(len(chunk)) < l.written[stream]-l.sent[stream]) {
				chunk = completeRunes(chunk)
				if len(chunk) == 0 {
					break
				}
			}
			frame := connector.NewLogFrame(l.id, stream, l.sent[stream], string(chunk))
			if l.truncated && !l.noted {
				frame.Truncated = true
			}
			if l.tails[stream] != nil && l.sent[stream] >= l.head[stream] {
				head := l.head[stream]
				frame.Head = &head
			}
			if err := send(frame); err != nil {
				l.persist()
				return true
			}
			if frame.Truncated {
				l.noted = true
			}
			l.recent[stream] = append(l.recent[stream], l.sent[stream])
			if len(l.recent[stream]) > jobRewindFrames {
				l.recent[stream] = l.recent[stream][1:]
			}
			l.sent[stream] += int64(len(chunk))
			frames++
		}
	}
	l.persist()
	for _, stream := range jobStreams {
		if l.sent[stream] < l.written[stream] {
			return true
		}
	}
	return false
}

// read is up to n bytes of a stream from `at`: from the spool below its head,
// from the tail past it, never across the two. Called with mu held, or on a
// stream that no longer moves.
func (l *jobLog) read(stream string, at int64, n int) ([]byte, error) {
	head := l.head[stream]
	if at >= head {
		t := l.tails[stream]
		if t == nil || at < t.start || at >= t.start+int64(len(t.buf)) {
			return nil, nil
		}
		from := at - t.start
		end := min(from+int64(n), int64(len(t.buf)))
		return append([]byte(nil), t.buf[from:end]...), nil
	}
	if at+int64(n) > head {
		n = int(head - at)
	}
	f, err := os.Open(l.path(stream))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, n)
	got, err := f.ReadAt(buf, at)
	if err != nil && !errors.Is(err, io.EOF) {
		return nil, err
	}
	return buf[:got], nil
}

func (l *jobLog) persist() {
	raw, _ := json.Marshal(l.sent)
	_ = os.WriteFile(filepath.Join(l.dir, "sent.json"), raw, 0o600)
}

// stderrTail is the end of what the job printed on stderr, for the reason of
// a failed ack.
func (l *jobLog) stderrTail(n int) string {
	l.mu.Lock()
	defer l.mu.Unlock()
	if t := l.tails["stderr"]; t != nil {
		return string(completeRunes(t.buf[max(len(t.buf)-n, 0):]))
	}
	size := l.written["stderr"]
	from := max(size-int64(n), 0)
	chunk, err := l.read("stderr", from, n)
	if err != nil {
		return ""
	}
	return string(completeRunes(chunk))
}

// remove deletes the spool, once everything in it reached Lore.
func (l *jobLog) remove() { _ = os.RemoveAll(l.dir) }

// completeRunes drops a trailing partial UTF-8 character, held back until
// the rest of it is written. Invalid bytes the job printed are kept: no later
// byte repairs them.
func completeRunes(b []byte) []byte {
	for i := len(b) - 1; i >= 0 && i >= len(b)-utf8.UTFMax; i-- {
		if utf8.RuneStart(b[i]) {
			if utf8.FullRune(b[i:]) {
				return b
			}
			return b[:i]
		}
	}
	return b
}
