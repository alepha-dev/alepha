package frontdoor

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"strconv"
	"strings"
)

/*
The confinement of the `cloudflared` replicas (#Q4858).

A remotely-managed tunnel's ingress is written by whoever holds the Cloudflare
API token, not by Bay. Were the replicas free to reach anything, a compromised
Lore or token could route a hostname to `ssh://localhost:22`, an app's loopback
port or a LAN address (the router, a NAS). So the replicas sit on their own
bridge, and one nftables table owned by Bay lets traffic from that bridge reach
three things only:

  - Bay's front-door listener, on the bridge's gateway (input hook);
  - Cloudflare's edge on port 7844, UDP for QUIC and TCP for the HTTP/2
    fallback, on public addresses only (forward hook);
  - the two public resolvers the replicas are pinned to, on port 53.

Everything else from the bridge is dropped: the host's other ports and public
addresses, every private, link-local and CGNAT range, and the other
containers. A drop in any netfilter base chain is final whatever Docker's own
rules accept, so this table never has to edit Docker's chains, and it works the
same over iptables-nft and iptables-legacy.

`inet` covers IPv4 and IPv6. The bridge has IPv6 off; the IPv6 rules drop
everything it would send anyway.
*/

// TableName is the nftables table Bay owns, `inet bay_frontdoor`.
const TableName = "bay_frontdoor"

// Resolvers are the DNS servers the replicas are pinned to (`--dns`), so a
// home LAN resolver is never needed and never reachable.
var Resolvers = []string{"1.1.1.1", "1.0.0.1"}

// EdgePort is where `cloudflared` reaches Cloudflare's edge.
const EdgePort = 7844

// privateRanges are the IPv4 destinations a replica may never reach, even on
// an allowed port: RFC 1918, loopback, link-local, CGNAT, and the
// unspecified, benchmark, multicast and reserved blocks.
var privateRanges = []string{
	"0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8",
	"169.254.0.0/16", "172.16.0.0/12", "192.168.0.0/16", "198.18.0.0/15",
	"224.0.0.0/4", "240.0.0.0/4",
}

/*
Ruleset is the table as `nft -f` reads it. Replaces the whole table: the
leading `add` then `delete` makes it apply whether or not it exists, and the
file is applied atomically, so there is never a moment with half the rules.
*/
func Ruleset() string {
	resolvers := strings.Join(Resolvers, ", ")
	private := strings.Join(privateRanges, ", ")
	port := strconv.Itoa(ListenPort)
	edge := strconv.Itoa(EdgePort)
	var b bytes.Buffer
	fmt.Fprintf(&b, "add table inet %s\n", TableName)
	fmt.Fprintf(&b, "delete table inet %s\n", TableName)
	fmt.Fprintf(&b, "table inet %s {\n", TableName)
	// To the host itself: the listener, and nothing else.
	b.WriteString("\tchain input {\n")
	b.WriteString("\t\ttype filter hook input priority -10; policy accept;\n")
	fmt.Fprintf(&b, "\t\tiifname \"%s\" ct state established,related accept\n", Bridge)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" ip daddr %s tcp dport %s accept\n", Bridge, Gateway, port)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" drop\n", Bridge)
	b.WriteString("\t}\n")
	// Through the host: Cloudflare on 7844 and the pinned resolvers on 53.
	b.WriteString("\tchain forward {\n")
	b.WriteString("\t\ttype filter hook forward priority -10; policy accept;\n")
	fmt.Fprintf(&b, "\t\tiifname \"%s\" ct state established,related accept\n", Bridge)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" ip daddr { %s } meta l4proto { tcp, udp } th dport 53 accept\n", Bridge, resolvers)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" ip daddr { %s } drop\n", Bridge, private)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" meta nfproto ipv4 meta l4proto { tcp, udp } th dport %s accept\n", Bridge, edge)
	fmt.Fprintf(&b, "\t\tiifname \"%s\" drop\n", Bridge)
	// Nothing reaches the replicas from another container either: the
	// established answers above are the only way back in.
	fmt.Fprintf(&b, "\t\toifname \"%s\" ct state established,related accept\n", Bridge)
	fmt.Fprintf(&b, "\t\toifname \"%s\" drop\n", Bridge)
	b.WriteString("\t}\n")
	b.WriteString("}\n")
	return b.String()
}

// RemoveRuleset deletes the table, and applies whether or not it exists.
func RemoveRuleset() string {
	return fmt.Sprintf("add table inet %s\ndelete table inet %s\n", TableName, TableName)
}

// Nft runs `nft` with a ruleset on stdin; a variable so tests can stand in.
var Nft = func(ctx context.Context, args []string, stdin string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "nft", args...)
	cmd.Stdin = strings.NewReader(stdin)
	return cmd.CombinedOutput()
}

// Apply installs the table. A failure is returned with nft's own words, and
// the caller starts no replica.
func Apply(ctx context.Context) error {
	if out, err := Nft(ctx, []string{"-f", "-"}, Ruleset()); err != nil {
		return fmt.Errorf("nft: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// Remove deletes the table, when the front door goes back to `none`.
func Remove(ctx context.Context) error {
	if out, err := Nft(ctx, []string{"-f", "-"}, RemoveRuleset()); err != nil {
		return fmt.Errorf("nft: %w: %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

// Installed reports whether the table is in place, as `bay doctor` and the
// replica manager check it before starting anything.
func Installed(ctx context.Context) (bool, error) {
	out, err := Nft(ctx, []string{"list", "table", "inet", TableName}, "")
	if err != nil {
		if strings.Contains(string(out), "No such file") || strings.Contains(string(out), "does not exist") {
			return false, nil
		}
		return false, fmt.Errorf("nft: %w: %s", err, strings.TrimSpace(string(out)))
	}
	text := string(out)
	return strings.Contains(text, "iifname \""+Bridge+"\"") && strings.Contains(text, "drop"), nil
}
