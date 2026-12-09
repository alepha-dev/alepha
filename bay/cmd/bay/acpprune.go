package main

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"time"
)

/*
The records of ACP sessions (#Q4649) and the conversations they point at are
pruned once unused for acpSessionRetention (#Q4818). A record is one file per
Lore session under `<root>/acp-sessions/<project>/<id>`, holding Copilot's own
id; Copilot keeps the conversation in the jobs user's
`~/.copilot/session-state/<copilot id>/`. Neither is removed by anything else,
so an Agent host would gather one of each per session, forever.

A record's age is its mtime: written on `session/new`, and touched on every
resume (acpSession.touch), so a conversation a member keeps going is never
pruned under them. The prune runs at the start of every Copilot agent job,
which is when the directory grows, and skips that job's own session.

The session-state directory goes with its record only when it is a real
directory directly under the jobs user's `~/.copilot/session-state`: the id is
a name (acpSessionID: no separator, never `.` or `..`), none of `~/.copilot`,
`session-state` and it may be a link, and the removal runs inside an os.Root
on the jobs user's home, so a record can never make Bay delete anything
elsewhere.
*/

// acpSessionRetention is how long a session record is kept since its last
// use: long enough to continue a chat or a run days later.
const acpSessionRetention = 30 * 24 * time.Hour

// touch marks the session used now, so the prune keeps it for another
// acpSessionRetention.
func (s *acpSession) touch(now time.Time) {
	_ = os.Chtimes(s.file, now, now)
}

/*
pruneACPSessions removes the session records under root unused since
`now - maxAge`, and the Copilot session-state directory each pointed at,
under copilotHome. `keep` is a record path left alone whatever its age (the
starting job's own). It returns how many records it removed.
*/
func pruneACPSessions(root, copilotHome string, maxAge time.Duration, now time.Time, keep string) int {
	base := filepath.Join(root, "acp-sessions")
	projects, err := os.ReadDir(base)
	if err != nil {
		return 0
	}
	cutoff := now.Add(-maxAge)
	removed := 0
	for _, project := range projects {
		if !project.IsDir() {
			continue
		}
		dir := filepath.Join(base, project.Name())
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		left := len(entries)
		for _, entry := range entries {
			file := filepath.Join(dir, entry.Name())
			if file == keep || !entry.Type().IsRegular() {
				continue
			}
			info, err := entry.Info()
			if err != nil || info.ModTime().After(cutoff) {
				continue
			}
			agentID := (&acpSession{file: file}).agentID()
			if err := os.Remove(file); err != nil && !errors.Is(err, fs.ErrNotExist) {
				continue
			}
			removed++
			left--
			if agentID != "" && copilotHome != "" {
				removeSessionState(copilotHome, agentID)
			}
		}
		if left == 0 {
			_ = os.Remove(dir)
		}
	}
	return removed
}

/*
removeSessionState removes `<copilotHome>/session-state/<id>` when
`~/.copilot`, `session-state` and the conversation are all real directories,
none a link. The removal itself goes through an os.Root opened on the jobs
user's home, so a link swapped in after the checks cannot lead it outside
that home. Anything else is left as it is.
*/
func removeSessionState(copilotHome, id string) {
	if !acpSessionID.MatchString(id) {
		return
	}
	states := filepath.Join(copilotHome, "session-state")
	for _, path := range []string{copilotHome, states, filepath.Join(states, id)} {
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() {
			return
		}
	}
	home, err := os.OpenRoot(filepath.Dir(copilotHome))
	if err != nil {
		return
	}
	defer home.Close()
	_ = home.RemoveAll(filepath.Join(filepath.Base(copilotHome), "session-state", id))
}
