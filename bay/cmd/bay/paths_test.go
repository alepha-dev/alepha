package main

import (
	"net"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// installerLayout points the installer's paths at temp ones and runs the test
// from an empty directory, so ./bay-data is absent unless the test makes it.
func installerLayout(t *testing.T) (root, sock string) {
	t.Helper()
	t.Chdir(t.TempDir())
	t.Setenv("BAY_ROOT", "")
	t.Setenv("BAY_SOCKET", "")
	root = servedRoot(t)
	dir, err := os.MkdirTemp("", "bay")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock = filepath.Join(dir, "control.sock")
	prevRoot, prevSock := installerRoot, installerSocket
	installerRoot, installerSocket = root, sock
	t.Cleanup(func() { installerRoot, installerSocket = prevRoot, prevSock })
	return root, sock
}

func listenSocket(t *testing.T, path string) {
	t.Helper()
	ln, err := net.Listen("unix", path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
}

func TestConnectorRootFallsBackToTheInstallersRoot(t *testing.T) {
	root, _ := installerLayout(t)
	got, err := connectorRoot(nil)
	if err != nil || got != root {
		t.Fatalf("connectorRoot on an installed host = %q, %v; want %q", got, err, root)
	}
}

func TestConnectorRootPrefersARealCheckoutRoot(t *testing.T) {
	installerLayout(t)
	if err := os.MkdirAll(defaultRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(defaultRoot, "state.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	got, err := connectorRoot(nil)
	if err != nil || got != defaultRoot {
		t.Fatalf("connectorRoot in a checkout = %q, %v; want %q", got, err, defaultRoot)
	}
}

func TestConnectorRootIgnoresAnEmptyInstallerDirectory(t *testing.T) {
	installerLayout(t)
	installerRoot = t.TempDir() // the directory exists, no state.json
	if _, err := connectorRoot(nil); err == nil {
		t.Fatal("an installer directory with no state.json must not count as a root")
	}
}

func TestConnectorRootFlagAndEnvStillWin(t *testing.T) {
	installerLayout(t)
	flag := servedRoot(t)
	if got, _ := connectorRoot([]string{"--root", flag}); got != flag {
		t.Fatalf("--root = %q, want %q", got, flag)
	}
	env := servedRoot(t)
	t.Setenv("BAY_ROOT", env)
	if got, _ := connectorRoot(nil); got != env {
		t.Fatalf("$BAY_ROOT = %q, want %q", got, env)
	}
}

func TestControlSocketFallsBackToTheInstallersSocket(t *testing.T) {
	_, sock := installerLayout(t)
	if got := controlSocketPath(); got != "" {
		t.Fatalf("no socket listening yet, got %q", got)
	}
	listenSocket(t, sock)
	if got := controlSocketPath(); got != sock {
		t.Fatalf("controlSocketPath = %q, want the installer's %q", got, sock)
	}
}

func TestControlSocketIgnoresAPlainFile(t *testing.T) {
	_, sock := installerLayout(t)
	if err := os.WriteFile(sock, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := controlSocketPath(); got != "" {
		t.Fatalf("a plain file is not a socket, got %q", got)
	}
}

func TestDoctorResolvesTheSameRoot(t *testing.T) {
	root, _ := installerLayout(t)
	if got, _ := resolveRoot(nil, installerRoot); got != root {
		t.Fatalf("doctor root = %q, want %q", got, root)
	}
	installerRoot = "/nonexistent/bay/data"
	if got, _ := resolveRoot(nil, installerRoot); got != installerRoot {
		t.Fatalf("doctor before the first serve = %q, want the installer's root", got)
	}
}

// unreadableInstallerRoot makes the installer's root one this user cannot
// look into, as /opt/bay/data (0700, owned by root) is for the admin user.
func unreadableInstallerRoot(t *testing.T) string {
	t.Helper()
	if os.Geteuid() == 0 {
		t.Skip("root reads every directory: the refusal is a non-root user's")
	}
	root, _ := installerLayout(t)
	t.Setenv("HOME", t.TempDir())
	t.Setenv("XDG_STATE_HOME", "")
	if err := os.Chmod(root, 0o000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(root, 0o755) })
	return root
}

func TestAnUnreadableRootIsNeverTakenForAMissingOne(t *testing.T) {
	root := unreadableInstallerRoot(t)
	_, _, err := resolveReachableRoot(nil, defaultRoot)
	if err == nil {
		t.Fatal("an unreadable installer root must stop the command, not fall back to ./bay-data")
	}
	for _, want := range []string{root, "sudo", "--root"} {
		if !strings.Contains(err.Error(), want) {
			t.Fatalf("the refusal %q does not name %q", err, want)
		}
	}
	// --root and $BAY_ROOT still name a root of the operator's choosing.
	flag := servedRoot(t)
	if got, _, err := resolveReachableRoot([]string{"--root", flag}, defaultRoot); err != nil || got != flag {
		t.Fatalf("--root = %q, %v; want %q", got, err, flag)
	}
	// A real ./bay-data in a checkout still wins over the server's root.
	if err := os.MkdirAll(defaultRoot, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(defaultRoot, "state.json"), []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	if got, _, err := resolveReachableRoot(nil, defaultRoot); err != nil || got != defaultRoot {
		t.Fatalf("a checkout's root = %q, %v; want %q", got, err, defaultRoot)
	}
}

func TestConfigJobsRefusesAnUnreadableRootAndWritesNothing(t *testing.T) {
	unreadableInstallerRoot(t)
	err := cmdConfigJobs([]string{"--max-jobs", "2"})
	if err == nil || !strings.Contains(err.Error(), "nothing was changed") {
		t.Fatalf("bay config jobs = %v; want the refusal", err)
	}
	for _, dir := range []string{defaultRoot, jobsDefaultRoot()} {
		if _, err := os.Stat(filepath.Join(dir, jobsConfigFile)); !os.IsNotExist(err) {
			t.Fatalf("%s/%s was written (%v)", dir, jobsConfigFile, err)
		}
	}
	if _, err := connectorRoot(nil); err == nil || !strings.Contains(err.Error(), "cannot read") {
		t.Fatalf("connectorRoot = %v; want the same refusal", err)
	}
	if err := cmdJobs([]string{"workspaces"}); err == nil || !strings.Contains(err.Error(), "cannot read") {
		t.Fatalf("bay jobs workspaces = %v; want the same refusal", err)
	}
}
