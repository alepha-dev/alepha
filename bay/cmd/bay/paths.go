package main

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
)

/*
Where a client command finds the Bay it talks to (#Q3156).

`install.sh` and the systemd unit `INSTALL.md` documents run
`bay serve --root /opt/bay/data --control-socket /run/bay/control.sock`, while
the client's own default is `./bay-data`, the layout of a developer running
`bay serve` in a checkout. Before this, the command Lore prints
(`bay connector set <url> <secret>`) failed as printed on an installed host,
and every guide repeated both flags on every client command.

One order, for the root and for the socket:

 1. the flag (`--root`, `--control-socket`);
 2. the environment (`$BAY_ROOT`, `$BAY_SOCKET`);
 3. `./bay-data`, when it is a real root (a `state.json`) or holds a socket,
    so a checkout is unaffected;
 4. the installer's layout, when it is real: `/opt/bay/data` with a
    `state.json`, `/run/bay/control.sock` being a socket.

The probe always looks for the marker, never for the directory alone: an
empty `/opt/bay/data` is not a Bay, and `connectorRoot` already trusts
`state.json` for that reason.

The installer's paths are variables so a test can point them at a temp
directory.
*/
var (
	installerRoot   = "/opt/bay/data"
	installerSocket = "/run/bay/control.sock"
)

// resolveRoot returns the root a client command should use, and which rule
// chose it. With no flag, no env and no real root at either default, it
// returns fallback: `./bay-data` for the connector (whose refusal then names
// it), the installer's root for `bay doctor`, which runs before the first
// `bay serve` and so cannot require a state.json.
func resolveRoot(args []string, fallback string) (root, source string) {
	for i, arg := range args {
		if arg == "--root" && i < len(args)-1 {
			root, source = args[i+1], "--root"
		}
	}
	if root != "" {
		return root, source
	}
	if env := os.Getenv("BAY_ROOT"); env != "" {
		return env, "$BAY_ROOT"
	}
	if isBayRoot(defaultRoot) {
		return defaultRoot, "the default root"
	}
	if isBayRoot(installerRoot) {
		return installerRoot, "the installer's root"
	}
	return fallback, "the default root"
}

// resolveReachableRoot is resolveRoot for a command that reads or writes a
// root's own files (`bay config jobs`, `bay jobs`, `bay connector`, #Q4846).
// A default root that is there but that this user cannot look into (`bay
// serve` runs as root, /opt/bay/data is 0700) used to read as no root at all,
// so the command fell back to ./bay-data, wrote a config nobody reads there
// and said it took effect. It now stops, naming the root and the fix.
//
// Only the defaults are probed: a root named by --root or $BAY_ROOT is the
// operator's choice, and the command's own read of it says what is wrong.
// `bay agent` keeps resolveRoot, since a user's agent runs its own root
// beside a server's, and so does `bay doctor`, which only reports.
func resolveReachableRoot(args []string, fallback string) (root, source string, err error) {
	root, source = resolveRoot(args, fallback)
	if source == "--root" || source == "$BAY_ROOT" || isBayRoot(root) {
		return root, source, nil
	}
	for _, dir := range []string{defaultRoot, installerRoot} {
		if err := unreadableRoot(dir); err != nil {
			shown := dir
			if abs, absErr := filepath.Abs(dir); absErr == nil {
				shown = abs
			}
			return "", "", fmt.Errorf(
				"a Bay root may be at %s, but this user cannot read it (%v): "+
					"run the command again with sudo, or pass --root DIR (or set $BAY_ROOT) "+
					"to name the root you mean; nothing was changed",
				shown, err)
		}
	}
	return root, source, nil
}

// unreadableRoot returns the error that keeps this user from seeing whether
// dir is a Bay root: a permission refusal, never a missing file.
func unreadableRoot(dir string) error {
	_, err := os.Stat(filepath.Join(dir, "state.json"))
	if errors.Is(err, fs.ErrPermission) {
		return err
	}
	return nil
}

// isBayRoot says whether `bay serve` has run from dir: the file it opens.
func isBayRoot(dir string) bool {
	info, err := os.Stat(filepath.Join(dir, "state.json"))
	return err == nil && info.Mode().IsRegular()
}

// isSocket says whether path is a unix socket, never just any file.
func isSocket(path string) bool {
	info, err := os.Lstat(path)
	return err == nil && info.Mode()&os.ModeSocket != 0
}
