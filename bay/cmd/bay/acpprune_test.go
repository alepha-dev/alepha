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

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", true); n != 2 {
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

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, starting, true); n != 0 {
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

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", true); n != 2 {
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

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", true); n != 1 {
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

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", true); n != 1 {
			t.Fatalf("pruned %d, want 1", n)
		}
		if !exists(filepath.Join(real, "session-state", "s-old")) {
			t.Fatal("a conversation behind a linked ~/.copilot was removed")
		}
	})

	t.Run("removes a conversation no record names once unused past the retention (#Q4831)", func(t *testing.T) {
		f := newACPPruneFixture(t)
		states := filepath.Join(f.home, "session-state")
		// state lays out a conversation no record names, last modified `age` ago.
		state := func(id string, age time.Duration) string {
			path := filepath.Join(states, id)
			if err := os.MkdirAll(path, 0o700); err != nil {
				t.Fatal(err)
			}
			when := f.now.Add(-age)
			if err := os.Chtimes(path, when, when); err != nil {
				t.Fatal(err)
			}
			return path
		}
		orphan := state("s-orphan", 31*24*time.Hour)
		fresh := state("s-fresh", 2*24*time.Hour)
		// An old directory whose log was appended to yesterday: in use.
		appended := state("s-appended", 60*24*time.Hour)
		events := filepath.Join(appended, "events.jsonl")
		if err := os.WriteFile(events, []byte("{}\n"), 0o600); err != nil {
			t.Fatal(err)
		}
		yesterday := f.now.Add(-24 * time.Hour)
		_ = os.Chtimes(events, yesterday, yesterday)
		old60 := f.now.Add(-60 * 24 * time.Hour)
		_ = os.Chtimes(appended, old60, old60)
		// Kept records whose conversations were not written for long.
		f.session(t, "acme", "lore-recent", "s-recent", 1*24*time.Hour)
		starting := f.session(t, "acme", "lore-starting", "s-starting", 60*24*time.Hour)
		for _, id := range []string{"s-recent", "s-starting"} {
			state(id, 60*24*time.Hour)
		}
		// An old link to elsewhere, never followed nor removed.
		elsewhere := filepath.Join(t.TempDir(), "precious")
		if err := os.MkdirAll(elsewhere, 0o700); err != nil {
			t.Fatal(err)
		}
		link := filepath.Join(states, "s-link")
		if err := os.Symlink(elsewhere, link); err != nil {
			t.Fatal(err)
		}
		old := f.now.Add(-60 * 24 * time.Hour)
		_ = os.Chtimes(elsewhere, old, old)

		if n := pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, starting, true); n != 0 {
			t.Fatalf("pruned %d records, want 0", n)
		}
		if exists(orphan) {
			t.Fatal("an old conversation no record names is still there")
		}
		for _, path := range []string{fresh, appended, filepath.Join(states, "s-recent"), filepath.Join(states, "s-starting"), link, elsewhere} {
			if !exists(path) {
				t.Fatalf("%s was removed", path)
			}
		}
	})

	t.Run("leaves conversations no record names when session-state is a link", func(t *testing.T) {
		f := newACPPruneFixture(t)
		real := filepath.Join(t.TempDir(), "states")
		if err := os.MkdirAll(filepath.Join(real, "s-orphan"), 0o700); err != nil {
			t.Fatal(err)
		}
		old := f.now.Add(-60 * 24 * time.Hour)
		_ = os.Chtimes(filepath.Join(real, "s-orphan"), old, old)
		if err := os.Remove(filepath.Join(f.home, "session-state")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(real, filepath.Join(f.home, "session-state")); err != nil {
			t.Fatal(err)
		}

		pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", true)
		if !exists(filepath.Join(real, "s-orphan")) {
			t.Fatal("a conversation behind a linked session-state was removed")
		}
	})

	t.Run("leaves conversations no record names when the jobs user is the person (bay agent)", func(t *testing.T) {
		f := newACPPruneFixture(t)
		mine := filepath.Join(f.home, "session-state", "s-by-hand")
		if err := os.MkdirAll(mine, 0o700); err != nil {
			t.Fatal(err)
		}
		old := f.now.Add(-90 * 24 * time.Hour)
		_ = os.Chtimes(mine, old, old)

		pruneACPSessions(f.root, f.home, acpSessionRetention, f.now, "", false)
		if !exists(mine) {
			t.Fatal("a conversation the person had by hand was removed")
		}
	})
}
