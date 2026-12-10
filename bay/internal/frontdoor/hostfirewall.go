package frontdoor

import (
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

/*
The host's own firewall (#Q4908).

The table above accepts a replica's connection to the listener, but an accept
in one nftables base chain is not final: every other base chain on the input
hook still sees the packet, and a drop in any of them wins. ufw is one: its
iptables INPUT chain (iptables-nft or legacy alike) has a drop policy and
knows nothing of bay-cfd0, so on a ufw host every request through the tunnel
hung, the kernel logging `[UFW BLOCK] IN=bay-cfd0 ... DPT=7880`.

So when ufw is installed, Bay adds the one rule that lets the bridge reach
the listener, through ufw itself so it survives a `ufw reload` and a reboot,
and deletes it when the front door goes back to `none`. The rule is added
whether ufw is active or not: a host that enables ufw later keeps its front
door. It opens nothing more than the table allows, which still drops every
other packet from the bridge first.

Another firewall (firewalld, a hand-written nftables ruleset with a drop
policy) is not edited: `bay doctor` proves the path from a replica, and the
guide names the rule to add.
*/

// ufwRule is the rule, as `ufw allow` and `ufw delete allow` both read it.
func ufwRule() []string {
	return []string{"in", "on", Bridge, "to", Gateway, "port", strconv.Itoa(ListenPort), "proto", "tcp"}
}

// UfwAllowCommand is the rule as an operator types it, for doctor and logs.
func UfwAllowCommand() string {
	return "sudo ufw allow " + strings.Join(ufwRule(), " ")
}

// Ufw runs `ufw` with args, and says whether it is installed; a variable so
// tests can stand in.
var Ufw = func(ctx context.Context, args ...string) (out []byte, installed bool, err error) {
	path, lookErr := exec.LookPath("ufw")
	if lookErr != nil {
		return nil, false, nil
	}
	out, err = exec.CommandContext(ctx, path, args...).CombinedOutput()
	return out, true, err
}

// OpenHostFirewall lets the replicas reach the listener through ufw, when ufw
// is installed; nothing otherwise. ufw skips a rule it already has.
func OpenHostFirewall(ctx context.Context) error {
	args := append([]string{"allow"}, ufwRule()...)
	args = append(args, "comment", "bay front door")
	out, installed, err := Ufw(ctx, args...)
	if !installed {
		return nil
	}
	if err != nil {
		return fmt.Errorf("ufw: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// CloseHostFirewall deletes the rule OpenHostFirewall added. A rule that is
// not there is not an error.
func CloseHostFirewall(ctx context.Context) error {
	// --force: ufw never stops on a question with no terminal to answer it.
	args := append([]string{"--force", "delete", "allow"}, ufwRule()...)
	out, installed, err := Ufw(ctx, args...)
	if !installed {
		return nil
	}
	if err != nil && !strings.Contains(string(out), "non-existent") {
		return fmt.Errorf("ufw: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}
