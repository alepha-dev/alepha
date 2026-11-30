package main

import "bytes"

/*
Redaction (#Q4639): a job's agent account never leaves the host.

The agent's tools inherit its environment, so one `env` in a job prints the
account's credential into its output. Everything Bay sends Lore about a job
passes through here first: the log, both streams, as it is spooled, and the
reply, the warning and the reason of its terminal ack. The exact value is
replaced by redactedMark wherever it appears, a value split across two writes
of the agent included.
*/

// redactedMark is what stands where a credential was.
const redactedMark = "[redacted]"

/*
streamRedactor redacts one stream, write by write. It holds back the end of
what it was given when that end could be the start of the secret, and only
that: a line end is never held, since a credential holds no whitespace, so a
reader waiting for a line is never kept waiting.
*/
type streamRedactor struct {
	secret []byte
	held   []byte
}

func newStreamRedactor(secret string) *streamRedactor {
	return &streamRedactor{secret: []byte(secret)}
}

// write answers what of p (after what was held) is safe to pass on.
func (r *streamRedactor) write(p []byte) []byte {
	if r == nil || len(r.secret) == 0 {
		return p
	}
	buf := append(r.held, p...)
	buf = bytes.ReplaceAll(buf, r.secret, []byte(redactedMark))
	keep := 0
	for k := min(len(r.secret)-1, len(buf)); k > 0; k-- {
		if bytes.HasPrefix(r.secret, buf[len(buf)-k:]) {
			keep = k
			break
		}
	}
	out := buf[:len(buf)-keep]
	r.held = append([]byte(nil), buf[len(buf)-keep:]...)
	return out
}

// flush answers what is still held, once nothing more will be written: an
// end that turned out not to be the secret.
func (r *streamRedactor) flush() []byte {
	if r == nil {
		return nil
	}
	out := r.held
	r.held = nil
	return out
}

// redactString replaces every occurrence of secret in s.
func redactString(s, secret string) string {
	if secret == "" {
		return s
	}
	return string(bytes.ReplaceAll([]byte(s), []byte(secret), []byte(redactedMark)))
}
