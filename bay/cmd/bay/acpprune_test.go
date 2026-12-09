package main

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

// acpPruneFixture lays out a bay root and a jobs user's ~/.copilot.
type acpPruneFixture struct {
	root, home string
	now        time.Time
}

func newACPPruneFixture(t *testing.T) acpPruneFixture {
	t.Helper()
	dir := t.TempDir()
	f := acpPruneFixture{root: filepath.Join(dir, "bay"), home: filepath.Join(dir, "home", ".copilot"), now: time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)}
	if err := os.MkdirAll(filepath.Join(f.home, "session-state"), 0o700); err != nil {
		t.Fatal(err)
	}
	return f
}

// session records Lore's session `id` as Copilot's `agent`, last used `age`
// ago, with Copilot's conversation directory beside it.
func (f acpPruneFixture) session(t *testing.T, project, id, agent string, age time.Duration) string {
	t.Helper()
	s := &acpSession{file: acpSessions(f.root, project, id)}
	if err := s.record(agent); err != nil {
		t.Fatal(err)
	}
	s.touch(f.now.Add(-age))
	state := filepath.Join(f.home, "session-state", agent)
	if err := os.MkdirAll(state, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(state, "events.jsonl"), []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	return s.file
}

func exists(path string) bool {
	_, err := os.Lstat(path)
	return err == nil
}

func TestPruneACPSessions(t *testing.T) {
	t.Run("removes a record unused past the retention with its conversation, and keeps a recent one", func(t *testing.T) {
		f := newACPPruneFixture(t)
		old := f.session(t, "acme", "lore-old", "s-old", 31*24*time.Hour)
		recent := f.session(t, "acme", "lore-recent", "s-recent", 29*24*time.Hour)
		gone := f.session(t, "crm", "lore-gone", "s-gone", 40*24*time.Hour)

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, ""); n != 2 {
			t.Fatalf("pruned %d, want 2", n)
		}
		if exists(old) || exists(filepath.Join(f.home, "session-state", "s-old")) {
			t.Fatal("the old record or its conversation is still there")
		}
		if !exists(recent) || !exists(filepath.Join(f.home, "session-state", "s-recent")) {
			t.Fatal("the recent record or its conversation was removed")
		}
		if exists(gone) || exists(filepath.Dir(gone)) {
			t.Fatal("an emptied project directory is still there")
		}
	})

	t.Run("keeps a record a resume touched, and the starting job's own", func(t *testing.T) {
		f := newACPPruneFixture(t)
		resumed := f.session(t, "acme", "lore-resumed", "s-resumed", 60*24*time.Hour)
		(&acpSession{file: resumed}).touch(f.now)
		starting := f.session(t, "acme", "lore-starting", "s-starting", 60*24*time.Hour)

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, starting); n != 0 {
			t.Fatalf("pruned %d, want 0", n)
		}
		for _, path := range []string{resumed, starting, filepath.Join(f.home, "session-state", "s-resumed"), filepath.Join(f.home, "session-state", "s-starting")} {
			if !exists(path) {
				t.Fatalf("%s was removed", path)
			}
		}
	})

	t.Run("never deletes through a link, nor outside session-state", func(t *testing.T) {
		f := newACPPruneFixture(t)
		elsewhere := filepath.Join(t.TempDir(), "precious")
		if err := os.MkdirAll(elsewhere, 0o700); err != nil {
			t.Fatal(err)
		}
		// A conversation directory replaced by a link to elsewhere.
		linked := f.session(t, "acme", "lore-linked", "s-linked", 40*24*time.Hour)
		state := filepath.Join(f.home, "session-state", "s-linked")
		if err := os.RemoveAll(state); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(elsewhere, state); err != nil {
			t.Fatal(err)
		}
		// A record naming a path rather than an id.
		escaping := &acpSession{file: acpSessions(f.root, "acme", "lore-escaping")}
		if err := os.MkdirAll(filepath.Dir(escaping.file), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(escaping.file, []byte("../../precious\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		escaping.touch(f.now.Add(-40 * 24 * time.Hour))

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, ""); n != 2 {
			t.Fatalf("pruned %d, want 2", n)
		}
		if exists(linked) || exists(escaping.file) {
			t.Fatal("a record past the retention is still there")
		}
		if !exists(elsewhere) || !exists(state) {
			t.Fatal("the link or what it points at was removed")
		}
	})

	t.Run("leaves every conversation when session-state itself is a link", func(t *testing.T) {
		f := newACPPruneFixture(t)
		f.session(t, "acme", "lore-old", "s-old", 40*24*time.Hour)
		real := filepath.Join(t.TempDir(), "states")
		if err := os.Rename(filepath.Join(f.home, "session-state"), real); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(real, filepath.Join(f.home, "session-state")); err != nil {
			t.Fatal(err)
		}

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, ""); n != 1 {
			t.Fatalf("pruned %d, want 1", n)
		}
		if !exists(filepath.Join(real, "s-old")) {
			t.Fatal("a conversation behind a linked session-state was removed")
		}
	})

	t.Run("leaves every conversation when ~/.copilot itself is a link", func(t *testing.T) {
		f := newACPPruneFixture(t)
		f.session(t, "acme", "lore-old", "s-old", 40*24*time.Hour)
		real := filepath.Join(t.TempDir(), "copilot")
		if err := os.Rename(f.home, real); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(real, f.home); err != nil {
			t.Fatal(err)
		}

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, ""); n != 1 {
			t.Fatalf("pruned %d, want 1", n)
		}
		if !exists(filepath.Join(real, "session-state", "s-old")) {
			t.Fatal("a conversation behind a linked ~/.copilot was removed")
		}
	})
}
