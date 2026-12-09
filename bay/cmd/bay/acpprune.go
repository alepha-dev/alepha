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

A Copilot run with no Lore session opens a conversation too, which no record
names (#Q4831). After the records, the prune removes every directory directly
under `session-state` that no remaining record names and in which nothing was
written for acpSessionRetention (the newest mtime of the directory and of
everything in it, links not followed), under the same rules. It does so only
when Bay runs its jobs as a dedicated user (it runs as root): under `bay
agent` a job runs as the person themself, whose `~/.copilot` also holds the
conversations they had with Copilot by hand, which Bay never removes.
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
starting job's own). `unrecorded` also removes the old conversations no
record names, for a jobs user that is not a person (#Q4831). It returns how
many records it removed.
*/
func pruneACPSessions(root, copilotHome string, maxAge time.Duration, now time.Time, keep string, unrecorded bool) int {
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
	if unrecorded && copilotHome != "" {
		pruneUnrecordedSessionStates(copilotHome, recordedAgentIDs(base), cutoff)
	}
	return removed
}

// recordedAgentIDs is the Copilot id of every session record left under
// base, the ones the prune kept.
func recordedAgentIDs(base string) map[string]bool {
	named := map[string]bool{}
	projects, err := os.ReadDir(base)
	if err != nil {
		return named
	}
	for _, project := range projects {
		if !project.IsDir() {
			continue
		}
		dir := filepath.Join(base, project.Name())
		entries, err := os.ReadDir(dir)
		if err != nil {
			continue
		}
		for _, entry := range entries {
			if !entry.Type().IsRegular() {
				continue
			}
			if id := (&acpSession{file: filepath.Join(dir, entry.Name())}).agentID(); id != "" {
				named[id] = true
			}
		}
	}
	return named
}

/*
pruneUnrecordedSessionStates removes each directory directly under
`<copilotHome>/session-state` that `named` does not hold and in which
nothing was written since cutoff (lastWritten): the conversations of Copilot runs that kept no
session (#Q4831). A link is never followed nor removed, and each removal goes
through removeSessionState.
*/
func pruneUnrecordedSessionStates(copilotHome string, named map[string]bool, cutoff time.Time) {
	states := filepath.Join(copilotHome, "session-state")
	for _, path := range []string{copilotHome, states} {
		info, err := os.Lstat(path)
		if err != nil || !info.IsDir() {
			return
		}
	}
	entries, err := os.ReadDir(states)
	if err != nil {
		return
	}
	for _, entry := range entries {
		id := entry.Name()
		if named[id] || !entry.IsDir() || entry.Type()&fs.ModeSymlink != 0 {
			continue
		}
		if lastWritten(filepath.Join(states, id)).After(cutoff) {
			continue
		}
		removeSessionState(copilotHome, id)
	}
}

// lastWritten is the newest mtime of dir and of everything under it, links
// not followed: appending to a conversation's log moves the file's mtime,
// not its directory's. A walk that fails reads as written now, so it is
// kept.
func lastWritten(dir string) time.Time {
	var newest time.Time
	err := filepath.WalkDir(dir, func(_ string, entry fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		info, err := entry.Info()
		if err != nil {
			return err
		}
		if info.ModTime().After(newest) {
			newest = info.ModTime()
		}
		return nil
	})
	if err != nil {
		return time.Now()
	}
	return newest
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
