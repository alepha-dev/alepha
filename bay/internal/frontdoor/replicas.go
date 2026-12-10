package frontdoor

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"strconv"
	"time"

	"github.com/alepha-dev/bay/internal/runner"
)

/*
The `cloudflared` replicas (#Q4858).

Two, so that one keeps traffic while the other restarts or updates: Cloudflare
spreads a tunnel's requests over every connected replica, and a replica that
goes away takes only its own connections with it. Each one:

  - runs from an image pinned by digest (runtimes.Cloudflared), with
    `--no-autoupdate`: Bay updates it, one replica at a time;
  - reads its token from a read-only mount (`--token-file`), never an
    environment variable or an argument, which `docker inspect`, /proc and an
    agent job running as Bay's user could all read. The mount is the token's
    directory, not the file: a bind-mounted file pins the inode it was given,
    so a token replaced by a rename would never reach a replica that Docker
    restarts. The token's serial (TokenSerial) is in the spec instead, so a new
    token is a new spec and the replicas are recreated, one at a time;
  - has no capability, a read-only root filesystem, `no-new-privileges` and a
    memory ceiling;
  - sits at a fixed address on the front-door network, its DNS pinned to the
    resolvers the nftables table allows;
  - serves its metrics on a fixed port, whose `/ready` says how many
    connections to Cloudflare it holds.

Restarted by Docker (`always`, with Docker's own backoff), and adopted across a
Bay restart like any app container: a container whose spec label matches is
left running.
*/

// ReplicaCount is how many replicas a front-door host runs.
const ReplicaCount = 2

// MetricsPort is where each replica serves `/ready` and `/metrics`, on its
// own address.
const MetricsPort = 20241

// TokenDirMount is where a replica sees the token's directory, read-only;
// TokenMount is the token file in it.
const (
	TokenDirMount = "/run/cloudflared"
	TokenFile     = "token"
	TokenMount    = TokenDirMount + "/" + TokenFile
)

// ReplicaUID is the user the cloudflared image runs as (distroless
// `nonroot`). The token's directory and file are owned by it (0500 and 0400),
// inside a directory only root can open on the host.
const ReplicaUID = 65532

// ReplicaMemoryBytes is each replica's memory ceiling.
const ReplicaMemoryBytes = 256 << 20

// ReplicaKey is the instance key of replica i (1-based). The leading
// underscore keeps it clear of every app key, which cannot start with one.
func ReplicaKey(i int) string {
	return "_frontdoor/cloudflared-" + strconv.Itoa(i)
}

// ReplicaAddress is replica i's fixed address on the front-door network.
func ReplicaAddress(i int) string {
	return "10.254.254." + strconv.Itoa(1+i)
}

// ReplicaAddresses are every replica's address: the only peers the
// front-door listener answers.
func ReplicaAddresses() []string {
	out := make([]string, 0, ReplicaCount)
	for i := 1; i <= ReplicaCount; i++ {
		out = append(out, ReplicaAddress(i))
	}
	return out
}

/*
TokenSerial names a token without revealing it: the first 12 hex characters
of its SHA-256. It is the one trace of the token in a replica's spec, so a
rotated token changes the spec and Bay recreates the replicas.
*/
func TokenSerial(token string) string {
	sum := sha256.Sum256([]byte(token))
	return hex.EncodeToString(sum[:])[:12]
}

// ReplicaSpec is replica i, running image with the token's directory at
// tokenDir; serial is TokenSerial of the token in it.
func ReplicaSpec(i int, image, tokenDir, serial string) runner.Spec {
	return runner.Spec{
		Key: ReplicaKey(i),
		Env: map[string]string{"BAY_TOKEN_SERIAL": serial},
		Sandbox: runner.Container{
			Image: image,
			// After the image's entrypoint, `cloudflared --no-autoupdate`.
			Cmd: []string{
				"tunnel", "--no-autoupdate",
				"--metrics", "0.0.0.0:" + strconv.Itoa(MetricsPort),
				"run", "--token-file", TokenMount,
			},
			Mounts:           []runner.Mount{{Source: tokenDir, Target: TokenDirMount, ReadOnly: true}},
			Network:          Network,
			IPv4Address:      ReplicaAddress(i),
			DNS:              Resolvers,
			User:             strconv.Itoa(ReplicaUID) + ":" + strconv.Itoa(ReplicaUID),
			DropCapabilities: true,
			ReadOnlyRootfs:   true,
			MemoryBytes:      ReplicaMemoryBytes,
			PidsLimit:        256,
			// cloudflared drains its connections on SIGTERM within its own
			// grace period (30 s by default).
			StopGrace: 35 * time.Second,
			// Never started by Docker on its own: after a reboot dockerd
			// would start them before Bay applies the nftables table, and
			// they would run unconfined until it does, or forever if Bay
			// fails to start. Bay starts them, and restarts them (Supervise).
			NoRestart: true,
		},
	}
}

// Readiness is what one replica's `/ready` says.
type Readiness struct {
	Ready       bool
	Connections int
	Err         error
}

// ReadyProbe asks one replica whether it is ready; a variable so tests can
// stand in for a network they cannot reach.
var ReadyProbe = func(ctx context.Context, i int) Readiness {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	url := "http://" + net.JoinHostPort(ReplicaAddress(i), strconv.Itoa(MetricsPort)) + "/ready"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return Readiness{Err: err}
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return Readiness{Err: err}
	}
	defer res.Body.Close()
	return ParseReady(res.StatusCode, json.NewDecoder(res.Body))
}

// ParseReady reads a `/ready` answer: 200 with `readyConnections` when the
// replica holds at least one connection, 503 otherwise.
func ParseReady(status int, body *json.Decoder) Readiness {
	var r struct {
		ReadyConnections int `json:"readyConnections"`
	}
	_ = body.Decode(&r)
	if status != http.StatusOK {
		return Readiness{Connections: r.ReadyConnections, Err: fmt.Errorf("not ready (%d)", status)}
	}
	return Readiness{Ready: r.ReadyConnections > 0, Connections: r.ReadyConnections}
}
