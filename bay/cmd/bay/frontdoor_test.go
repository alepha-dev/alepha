package main

import (
	"errors"
	"testing"
)

func TestFrontDoorSupportNamesTheFirstConditionThatFailed(t *testing.T) {
	ok := func() error { return nil }
	fail := func() error { return errors.New("no") }
	root := func() int { return 0 }
	user := func() int { return 1000 }
	cases := []struct {
		name  string
		probe frontDoorProbe
		want  string
	}{
		{"supported", frontDoorProbe{goos: "linux", euid: root, docker: ok, nft: ok}, ""},
		{"macOS", frontDoorProbe{goos: "darwin", euid: root, docker: ok, nft: ok}, "the front door runs on Linux only"},
		{"user mode", frontDoorProbe{goos: "linux", euid: user, docker: ok, nft: ok}, "bay is not running as root"},
		{"no docker", frontDoorProbe{goos: "linux", euid: root, docker: fail, nft: ok}, "docker is not reachable"},
		{"no nft", frontDoorProbe{goos: "linux", euid: root, docker: ok, nft: fail}, "the nft binary is missing: install nftables"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			supported, why := c.probe.check()
			if supported != (c.want == "") || why != c.want {
				t.Fatalf("got %v %q, want %q", supported, why, c.want)
			}
		})
	}
}
