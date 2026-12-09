package frontdoor

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/alepha-dev/bay/internal/runner"
)

func TestRulesetLetsTheBridgeReachTheListenerDNSAndCloudflareOnly(t *testing.T) {
	r := Ruleset()
	for _, want := range []string{
		"add table inet bay_frontdoor\ndelete table inet bay_frontdoor\n",
		`iifname "bay-cfd0" ip daddr 10.254.254.1 tcp dport 7880 accept`,
		`iifname "bay-cfd0" ip daddr { 1.1.1.1, 1.0.0.1 } meta l4proto { tcp, udp } th dport 53 accept`,
		`iifname "bay-cfd0" meta nfproto ipv4 meta l4proto { tcp, udp } th dport 7844 accept`,
		"type filter hook input",
		"type filter hook forward",
	} {
		if !strings.Contains(r, want) {
			t.Errorf("ruleset lacks %q:\n%s", want, r)
		}
	}
	// The private ranges are dropped BEFORE 7844 is accepted: a LAN host on
	// 7844 is still a LAN host.
	drop := strings.Index(r, "192.168.0.0/16")
	accept := strings.Index(r, "th dport 7844 accept")
	if drop < 0 || accept < 0 || drop > accept {
		t.Fatalf("private ranges must be dropped before 7844 is accepted:\n%s", r)
	}
	for _, private := range []string{"10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16", "127.0.0.0/8"} {
		if !strings.Contains(r, private) {
			t.Errorf("ruleset does not drop %s", private)
		}
	}
	// Each chain ends by dropping whatever the bridge sent that nothing above
	// accepted: the host's other ports, other containers, the rest.
	if strings.Count(r, "iifname \"bay-cfd0\" drop") != 2 {
		t.Fatalf("both chains must end on a drop from the bridge:\n%s", r)
	}
}

func TestApplyAndRemoveSpeakToNft(t *testing.T) {
	var got []string
	saved := Nft
	t.Cleanup(func() { Nft = saved })
	Nft = func(_ context.Context, args []string, stdin string) ([]byte, error) {
		got = append(got, strings.Join(args, " ")+"|"+stdin)
		return nil, nil
	}
	if err := Apply(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := Remove(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || !strings.HasPrefix(got[0], "-f -|") || !strings.Contains(got[0], "chain forward") ||
		got[1] != "-f -|"+RemoveRuleset() {
		t.Fatalf("nft calls: %q", got)
	}

	Nft = func(context.Context, []string, string) ([]byte, error) {
		return []byte("Error: Could not process rule: Operation not permitted"), errors.New("exit status 1")
	}
	if err := Apply(context.Background()); err == nil || !strings.Contains(err.Error(), "Operation not permitted") {
		t.Fatalf("a failed apply must carry nft's words, got %v", err)
	}
	ok, err := Installed(context.Background())
	if ok || err == nil {
		t.Fatalf("a failing nft must not read as installed: %v %v", ok, err)
	}
	Nft = func(context.Context, []string, string) ([]byte, error) {
		return []byte("Error: No such file or directory"), errors.New("exit status 1")
	}
	if ok, err := Installed(context.Background()); ok || err != nil {
		t.Fatalf("a missing table reads as not installed, no error: %v %v", ok, err)
	}
}

func TestReplicasAreHardenedAndReadTheirTokenFromAFile(t *testing.T) {
	const token = "eyJhIjoiYWNjb3VudCIsInQiOiJ0dW5uZWwiLCJzIjoic2VjcmV0In0="
	spec := ReplicaSpec(2, "cloudflare/cloudflared:latest@sha256:abc", "/var/lib/bay/frontdoor/cloudflared", TokenSerial(token))
	c := spec.Sandbox.(runner.Container)
	if spec.Key != "_frontdoor/cloudflared-2" || c.IPv4Address != "10.254.254.3" || c.Network != Network {
		t.Fatalf("replica 2 placed wrong: %+v", spec)
	}
	if !c.DropCapabilities || !c.ReadOnlyRootfs || c.MemoryBytes == 0 || c.User != "65532:65532" {
		t.Fatalf("replica not hardened: %+v", c)
	}
	if len(c.Mounts) != 1 || !c.Mounts[0].ReadOnly || c.Mounts[0].Target != TokenDirMount {
		t.Fatalf("token mount wrong: %+v", c.Mounts)
	}
	args := strings.Join(c.Cmd, " ")
	if !strings.Contains(args, "--token-file "+TokenMount) || !strings.Contains(args, "--no-autoupdate") ||
		!strings.Contains(args, "--metrics 0.0.0.0:20241") {
		t.Fatalf("replica args: %s", args)
	}
	if strings.Contains(args, "--token ") || strings.Contains(args, token) {
		t.Fatal("the token must never be an argument")
	}
	for k, v := range spec.Env {
		if strings.Contains(v, token) || k != "BAY_TOKEN_SERIAL" {
			t.Fatalf("the token must never be an environment variable: %s", k)
		}
	}
	if TokenSerial(token) == TokenSerial(token+"x") || len(TokenSerial(token)) != 12 {
		t.Fatal("a new token must change the serial, and the serial must stay short")
	}
	if strings.Join(c.DNS, ",") != "1.1.1.1,1.0.0.1" {
		t.Fatalf("dns %v", c.DNS)
	}
}

func TestParseReady(t *testing.T) {
	dec := func(s string) *json.Decoder { return json.NewDecoder(bytes.NewBufferString(s)) }
	if r := ParseReady(http.StatusOK, dec(`{"status":200,"readyConnections":4}`)); !r.Ready || r.Connections != 4 {
		t.Fatalf("%+v", r)
	}
	if r := ParseReady(http.StatusServiceUnavailable, dec(`{"status":503,"readyConnections":0}`)); r.Ready || r.Err == nil {
		t.Fatalf("%+v", r)
	}
}
