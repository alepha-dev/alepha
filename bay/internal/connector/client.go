package connector

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode/utf8"

	"github.com/gorilla/websocket"
)

/*
Wire format v1, folio #1198.

Lore's `$channel` schemas are the source of truth: `hostServerFrameSchema.ts`
for what arrives here and `hostClientFrameSchema.ts` for what leaves.
These structs mirror them by hand, and the end-to-end test (#1628) is what
catches the two drifting apart. Every frame Lore sends also carries a
`__alephaRoom` key stamped by the framework; `encoding/json` drops it as an
unknown field, which is the whole handling it needs.

The machine speaks first. On production the handler on the Lore side runs
inside the Durable Object holding the socket and can only reply into it, so
nothing arrives before this side sends `hello`: Lore answers with `welcome`
and then every command still unacknowledged, oldest first.
*/

// Protocol is the wire format this Bay speaks.
const Protocol = 1

// Command is what Lore asks for. The vocabulary is closed and enumerated on
// both sides: `kind` is an enum, `app` and `environment` name an instance this
// Bay already has, and nothing here is a path, a shell command or an argument
// list. The executor (#1621) is where an unknown kind is refused.
type Command struct {
	ID          string `json:"id"`
	Kind        string `json:"kind"`
	App         string `json:"app"`
	Environment string `json:"environment"`
	// Project is the Lore project this copy belongs to, and it is what keeps
	// two projects off each other's instance.
	//
	// ⚠️ Empty for `alepha platform`, which has no project and keeps composing
	// `<app>-<env>`. Present for a Lore deploy, where two projects that each
	// call an app `api` and deploy `production` onto one machine would
	// otherwise share a directory, a subdomain and a set of backups.
	//
	// Empty is also what an older Lore sends, so it degrades to the previous
	// behaviour rather than to a wrong one.
	Project  string    `json:"project,omitempty"`
	Artifact *Artifact `json:"artifact,omitempty"`
	// Runtime names the slice of a multi-runtime artifact a `deploy` runs
	// ("node", "bun"), the one the Lore deploy asked for. Empty takes the
	// artifact's declared order, which is what an older Lore sends.
	Runtime string   `json:"runtime,omitempty"`
	Logs    *LogsAsk `json:"logs,omitempty"`
	// Stack names the stack environment of a `stack-deploy`, with
	// Environment. Its Artifact is the revision bundle, or Revision names an
	// earlier revision to roll back to.
	Stack    string `json:"stack,omitempty"`
	Revision int    `json:"revision,omitempty"`
	// Version is the release an `upgrade` installs, a strict x.y.z. The only
	// thing the verb is told: no address, no path, no checksum.
	Version string `json:"version,omitempty"`
	// Routes are the stack environment's full-domain routes as Lore holds
	// them. Present (even empty) replaces the environment's routes; absent
	// leaves them as they are, which is what an older Lore sends.
	Routes *[]StackRoute `json:"routes,omitempty"`
	// BaseDomain is what the compose file's route labels resolve against.
	// Empty leaves the environment's own.
	BaseDomain string `json:"baseDomain,omitempty"`
	// Service names the app service of Stack a `deploy` is for: the artifact
	// goes into that member alone, blue/green, and nothing else of the stack
	// is touched.
	Service string `json:"service,omitempty"`
	// Domains are the hosts a `deploy` makes the copy answer on, canonical
	// first. Present replaces the copy's list; absent keeps the stored one,
	// which is what an older Lore sends. The same contract as Routes on a
	// stack deploy: it is how a copy's domain changes without SSH (#Q3795).
	Domains *[]string `json:"domains,omitempty"`
	// Tag labels a console `backup`; empty for an untagged one.
	Tag string `json:"tag,omitempty"`
	// Policy is a `backup-policy`'s operator layer: an object sets it, JSON
	// null (or absent) clears it.
	Policy json.RawMessage `json:"policy,omitempty"`
	// Restore says which backup a `restore` or `backup-verify` reads.
	Restore *RestoreAsk `json:"restore,omitempty"`
	// JobCommandID names the `job-run` command a `job-cancel` stops. The
	// whole of what a cancel is told: the job itself is pulled by the run's
	// own id, never carried in a frame.
	JobCommandID string `json:"jobCommandId,omitempty"`
	// Message is what a `job-message` writes to the running job
	// JobCommandID names (#Q4456): a member's words, one user message.
	Message string `json:"message,omitempty"`
	// Workspace names the job workspace a `job-workspace-remove` deletes,
	// under Project (#Q4218). Empty deletes every workspace of the project.
	Workspace string `json:"workspace,omitempty"`
	// MaxJobs, MaxReadJobs and MaxChatJobs are the lane widths a `jobs-limits`
	// writes into jobs.json (#Q4543, #Q4892), as `bay config jobs --max-jobs`,
	// `--max-read-jobs` and `--max-chat-jobs` do. Zero leaves that one as it is.
	MaxJobs     int `json:"maxJobs,omitempty"`
	MaxReadJobs int `json:"maxReadJobs,omitempty"`
	MaxChatJobs int `json:"maxChatJobs,omitempty"`
}

/*
RestoreAsk names a backup the way `bay restore` does: Key or At (read in Tz,
the policy's timezone by default), neither for the newest; From for another
instance's data. Reason is required for a real restore and recorded with it.
*/
type RestoreAsk struct {
	Key    string `json:"key,omitempty"`
	At     string `json:"at,omitempty"`
	Tz     string `json:"tz,omitempty"`
	From   string `json:"from,omitempty"`
	Reason string `json:"reason,omitempty"`
	DryRun bool   `json:"dryRun,omitempty"`
}

// StackRoute is one full domain one service of a stack environment answers on.
type StackRoute struct {
	Service string `json:"service"`
	Domain  string `json:"domain"`
}

// LogsAsk is how much of a journal a `logs` command wants.
//
// Three bounded numbers and one bounded pattern, and nothing that is a path,
// a shell fragment or an argument list. Lore's schema enforces the bounds;
// the executor clamps `Lines` again against this machine's own ceiling,
// because a sink is not something to trust with a limit that protects the
// host.
type LogsAsk struct {
	Lines        int    `json:"lines"`
	SinceSeconds int    `json:"sinceSeconds,omitempty"`
	Grep         string `json:"grep,omitempty"`
}

// Artifact names the bytes a deploy fetches, by digest. The bytes themselves
// are pulled by command id from the sink (#1622), never carried here.
type Artifact struct {
	ID     string `json:"id"`
	SHA256 string `json:"sha256"`
	Size   int64  `json:"size"`
}

// Ack is what this Bay says about a command: `running` on pickup, then `done`
// or `failed` with a reason, over the same connection.
type Ack struct {
	Type   string `json:"type"`
	ID     string `json:"id"`
	Status string `json:"status"`
	Step   string `json:"step,omitempty"`
	Reason string `json:"reason,omitempty"`
	// URL is where a deploy answers, on its terminal `done` ack only
	// (#Q3155): `https://<the instance's canonical domain>/`, what `bay deploy`
	// prints. Optional on the wire, so a Lore that predates it ignores it.
	URL string `json:"url,omitempty"`
	// AppSecretSource is where the deployed instance's APP_SECRET came from
	// (kept, snapshot, lore, minted), and Warning what the deploy has to say
	// without failing (an empty database, a key minted over restored data),
	// on a deploy's terminal `done` ack only. Never the key nor its hash.
	// Optional, like URL: an older Lore drops them.
	AppSecretSource string `json:"appSecretSource,omitempty"`
	Warning         string `json:"warning,omitempty"`
	// ExitCode is a `job-run`'s process exit status, on its terminal ack when
	// the process ran to an exit (a timeout or a cancel kills it, and says so
	// in Status instead). Optional, like URL.
	ExitCode *int `json:"exitCode,omitempty"`
	// Commit is the commit a `job-run`'s source resolved (#E173), on its
	// terminal ack: what a read job read, what a write job's branch started
	// from. Optional, like ExitCode.
	Commit string `json:"commit,omitempty"`
	// Result is an agent job's final reply (#Q4288), read from its stream,
	// on its terminal ack; cut to MaxAckResult, with ResultTruncated then.
	// Absent when the agent printed no result line, or an error one.
	// Optional, like Commit: an older Lore drops it.
	Result          string `json:"result,omitempty"`
	ResultTruncated bool   `json:"resultTruncated,omitempty"`
	// Totals is what an agent job's run cost, as its agent CLI reported it at
	// its end (#Q4293): turns, tokens in and out, dollars. On its terminal
	// ack, absent when the stream ended on no result line. Optional, like
	// Result: an older Lore drops it.
	Totals *JobTotals `json:"totals,omitempty"`
}

// JobTotals is an agent run's turns, tokens and cost, as its agent CLI's
// final result line says them (#Q4293). Each is absent when the CLI did not
// say it. InputTokens counts the cache's reads and writes too, as Lore's job
// page counts them.
type JobTotals struct {
	Turns        *int     `json:"turns,omitempty"`
	InputTokens  *int64   `json:"inputTokens,omitempty"`
	OutputTokens *int64   `json:"outputTokens,omitempty"`
	CostUSD      *float64 `json:"costUsd,omitempty"`
}

// The terminal statuses a `job-run` may end in beside `done` and `failed`:
// killed at its deadline, or stopped by a `job-cancel`.
const (
	AckTimedOut  = "timed_out"
	AckCancelled = "cancelled"
)

// MaxAckWarning is what Lore's ack schema accepts of a warning.
const MaxAckWarning = 2000

// MaxAckResult is the most of an agent's reply an ack carries, in bytes.
const MaxAckResult = 32 << 10

// CutResult bounds a reply to MaxAckResult on a character boundary, and says
// whether it was cut.
func CutResult(s string) (string, bool) {
	if len(s) <= MaxAckResult {
		return s, false
	}
	b := []byte(s[:MaxAckResult])
	for len(b) > 0 && !utf8.Valid(b) {
		b = b[:len(b)-1]
	}
	return string(b), true
}

// CutWarning bounds a warning to what Lore accepts.
func CutWarning(s string) string { return cut(s, MaxAckWarning) }

// MaxAckStep and MaxAckReason are what Lore's ack schema accepts. An ack over
// either limit is refused whole by the sink, which would read as a command
// that was never acknowledged, so the text is cut here rather than dropped
// there.
const (
	MaxAckStep   = 32
	MaxAckReason = 2000
)

// NewAck builds an ack frame; the type is always "ack".
func NewAck(id, status, step, reason string) Ack {
	return Ack{Type: "ack", ID: id, Status: status, Step: cut(step, MaxAckStep), Reason: cut(reason, MaxAckReason)}
}

// cut truncates to n runes, marking the cut.
func cut(s string, n int) string {
	runes := []rune(s)
	if len(runes) <= n {
		return s
	}
	return string(runes[:n-1]) + "…"
}

// Stats is the gauge this Bay pushes on its interval (#1623).
//
// DiskPercent (the filesystem holding Bay's root) and Load1 are optional: a
// gauge that cannot read them leaves them out, and Lore keeps the CPU and
// memory series either way.
type Stats struct {
	Type          string   `json:"type"`
	CPUPercent    float64  `json:"cpuPercent"`
	MemoryPercent float64  `json:"memoryPercent"`
	DiskPercent   *float64 `json:"diskPercent,omitempty"`
	Load1         *float64 `json:"load1,omitempty"`
	At            string   `json:"at"`
}

// serverFrame is the union of everything Lore sends, decoded once and
// dispatched on `type`. One struct rather than three because the discriminator
// has to be read before the shape is known, and a second decode of the same
// bytes buys nothing.
type serverFrame struct {
	Type string `json:"type"`

	// welcome and config. The host block keeps its JSON key (Bay wire v1),
	// the word Lore used before #E147, which every running Bay and
	// every Lore speak.
	Protocol int `json:"protocol,omitempty"`
	Host     struct {
		ID   string `json:"id"`
		Slug string `json:"slug"`
	} `json:"estate,omitempty"`
	DeployAllowed        bool     `json:"deployAllowed,omitempty"`
	JobsAllowed          bool     `json:"jobsAllowed,omitempty"`
	StatsIntervalSeconds int      `json:"statsIntervalSeconds,omitempty"`
	Features             []string `json:"features,omitempty"`
	WatchUnits           []string `json:"watchUnits,omitempty"`
	// FrontDoor is the host's front door (frontdoor.go); absent reads as
	// `none`.
	FrontDoor *FrontDoor `json:"frontDoor,omitempty"`

	// frontdoor-token: the tunnel token, with the tunnel it belongs to. Read
	// once, written to the token file, and never kept on the frame or logged.
	TunnelID string `json:"tunnelId,omitempty"`
	Token    string `json:"token,omitempty"`

	// command
	ID          string        `json:"id,omitempty"`
	Kind        string        `json:"kind,omitempty"`
	App         string        `json:"app,omitempty"`
	Environment string        `json:"environment,omitempty"`
	Project     string        `json:"project,omitempty"`
	Artifact    *Artifact     `json:"artifact,omitempty"`
	Logs        *LogsAsk      `json:"logs,omitempty"`
	Stack       string        `json:"stack,omitempty"`
	Revision    int           `json:"revision,omitempty"`
	Routes      *[]StackRoute `json:"routes,omitempty"`
	// Domains rides a `deploy` (#Q3795): absent keeps the copy's stored
	// list, present replaces it. Without this field the frame dropped what
	// Lore sent, and `lore deploy --domain` reached no deploy (#Q4904).
	Domains     *[]string       `json:"domains,omitempty"`
	BaseDomain  string          `json:"baseDomain,omitempty"`
	Service     string          `json:"service,omitempty"`
	Tag         string          `json:"tag,omitempty"`
	Version     string          `json:"version,omitempty"`
	Policy      json.RawMessage `json:"policy,omitempty"`
	Restore     *RestoreAsk     `json:"restore,omitempty"`
	JobCommand  string          `json:"jobCommandId,omitempty"`
	Message     string          `json:"message,omitempty"`
	Workspace   string          `json:"workspace,omitempty"`
	MaxJobs     int             `json:"maxJobs,omitempty"`
	MaxReadJobs int             `json:"maxReadJobs,omitempty"`
	MaxChatJobs int             `json:"maxChatJobs,omitempty"`
}

// Handler receives what the connection delivers. The executor (#1621) is the
// real one; nil means every command is refused with a reason rather than left
// unacknowledged.
type Handler interface {
	// Welcome is called on every welcome and config frame, after it has been
	// cached on disk for the commands that run in another process.
	Welcome(w Welcome)
	// Command is called for every command frame, on its own goroutine so a
	// long deploy never blocks the read loop or the keepalive. It acknowledges
	// through send, which fails if the connection is gone; the executor keeps
	// the outcome and Lore's reconciliation redelivers the id, so a lost ack
	// is re-sent from what was stored rather than re-run.
	Command(ctx context.Context, cmd Command, send func(Ack) error)
	// Inventory is what the machine reports about its apps, assembled on
	// demand. False means there is nothing to say, and nothing is pushed:
	// a frame of zeros would read as a host that lost every app.
	//
	// The host block is not filled here. It comes from the gauge, which this
	// client owns, and the executor knows about apps.
	Inventory(ctx context.Context) (Inventory, bool)
}

// Conn is what the client needs from a websocket, satisfied by
// *websocket.Conn and narrow enough to fake.
type Conn interface {
	ReadJSON(v any) error
	WriteJSON(v any) error
	WriteControl(messageType int, data []byte, deadline time.Time) error
	SetReadDeadline(t time.Time) error
	SetPongHandler(h func(appData string) error)
	Close() error
}

// Dialer opens one connection. The default is gorilla's; tests substitute
// one that counts.
type Dialer func(ctx context.Context, url string, header http.Header) (Conn, error)

// ErrNotConnected is what Send answers while the socket is down: the caller
// keeps its outcome and the reconciliation on the next connect asks again.
var ErrNotConnected = errors.New("not connected to lore")

const (
	// DefaultPingInterval is how often this Bay pings. The server does not
	// always ping: Lore's Node provider does every 30 s, the Cloudflare
	// Durable Object never does, so a half-open connection on production
	// would sit there until a send failed. Cloudflare answers protocol pings
	// without waking the object, so this costs the sink nothing.
	DefaultPingInterval = 30 * time.Second
	// DefaultPongWait is how long a ping may go unanswered before the
	// connection is called dead and redialed.
	DefaultPongWait = 10 * time.Second
	// DefaultMinBackoff and DefaultMaxBackoff bound the reconnect delay,
	// with full jitter in between.
	DefaultMinBackoff = time.Second
	DefaultMaxBackoff = 60 * time.Second
	// DefaultDialTimeout bounds one handshake.
	DefaultDialTimeout = 15 * time.Second
)

/*
Client holds one connection to the configured sink open for the life of the
process, and redials it when it drops.

An unreachable or dropped connection is normal, not exceptional: Lore
redeploys, networks blip. The outage is logged once when it starts and once
when it ends, never on every attempt, because a stack trace every minute of
somebody else's outage is how a log stops being read. Nothing `bay serve` does
for its apps waits on this: the loop runs beside the proxy and touches nothing
of it.

There is no tick for commands. They arrive as pushes over the open socket the
instant Lore queues them; the only clocks here are the keepalive ping and the
reconnect backoff, and neither has anything to do with command latency.
*/
type Client struct {
	Store   *Store
	Status  *Status
	Log     *slog.Logger
	Handler Handler
	// Reload wakes the loop after `bay connector set` or `clear`, so a new
	// sink is dialed now rather than at the end of the current backoff.
	Reload <-chan struct{}
	// Gauge reads the host for the stats frames; nil pushes nothing.
	Gauge Gauge
	// Events is the spool of events waiting for Lore; nil sends none.
	Events *EventSpool
	// Version is what `bay version` prints, carried on the inventory frame so
	// the console can say which Bay reported. It enters here rather than
	// being read: `version` is a package main variable stamped at link time
	// and internal/connector cannot import main.
	Version string
	// UpgradeMode says whether this Bay can take an `upgrade`: "handoff",
	// "restart" or "manual". It enters here for the reason Version does.
	UpgradeMode string
	// Mode is stamped on the inventory's host block: ModeMonitor for `bay
	// agent` (#Q4002), empty for `bay serve`.
	Mode string
	// Units reads the systemd units Lore asks this machine to watch; nil
	// watches nothing.
	Units UnitReader
	// Certificates reads the TLS certificates of the domains the inventory's
	// apps serve (#Q4441); nil for a Bay that serves no TLS.
	Certificates CertificateReader
	// FrontDoor reports the front door on the inventory's host block
	// (frontdoor.go); nil reports nothing.
	FrontDoor FrontDoorReader
	// UnitPollInterval is how often the watched units are read;
	// DefaultUnitPollInterval when zero.
	UnitPollInterval time.Duration
	// MinStatsInterval floors whatever interval Lore names.
	MinStatsInterval time.Duration
	// MinInventoryInterval is the floor between two inventory pushes,
	// whatever asked for them. Assembling one is a `systemctl show` per
	// instance, and a burst of finished commands must cost this machine a
	// bounded amount of work.
	MinInventoryInterval time.Duration

	Dial         Dialer
	PingInterval time.Duration
	PongWait     time.Duration
	MinBackoff   time.Duration
	MaxBackoff   time.Duration
	DialTimeout  time.Duration
	Now          func() time.Time

	mu   sync.Mutex
	conn Conn

	// statsSeconds is the interval the last welcome or config named;
	// statsKick asks the stats loop for a push now.
	statsSeconds atomic.Int64
	statsKick    chan struct{}
	// inventoryKick is deliberately a SECOND channel rather than a reason
	// carried on the first. A stats push also writes a series sample when the
	// host collects one, so a refresh button wired to statsKick would add a
	// sample to the day's average every time somebody clicked it.
	inventoryKick chan struct{}
	channelsOnce  sync.Once

	inventoryMu   sync.Mutex
	lastInventory time.Time

	// unitsMu guards the watched list and the states last read from it;
	// unitsKick asks the units loop to read now.
	unitsMu      sync.Mutex
	watchedUnits []string
	units        []UnitState
	unitsKick    chan struct{}

	// generation counts the connections this client has held, so a job's log
	// streamer can tell a socket that dropped and came back (and rewind what
	// it sent into the dying one) from one that stayed up.
	generation atomic.Uint64

	// eventsOK is whether the Lore on the current connection said it takes
	// event frames. Reset on every dial: a Lore rolled back to a version
	// without them must not be sent one.
	eventsOK atomic.Bool
	// flushMu keeps one flush at a time: the welcome and the append loop both
	// flush, and two at once would send the same pending events twice.
	flushMu sync.Mutex
}

// ensureChannels creates the kick channels exactly once, so a kick that
// arrives before Run has somewhere to go rather than racing with defaults.
func (c *Client) ensureChannels() {
	c.channelsOnce.Do(func() {
		if c.statsKick == nil {
			c.statsKick = make(chan struct{}, 1)
		}
		if c.inventoryKick == nil {
			c.inventoryKick = make(chan struct{}, 1)
		}
		if c.unitsKick == nil {
			c.unitsKick = make(chan struct{}, 1)
		}
	})
}

func (c *Client) defaults() {
	if c.Dial == nil {
		c.Dial = gorillaDial
	}
	if c.PingInterval == 0 {
		c.PingInterval = DefaultPingInterval
	}
	if c.PongWait == 0 {
		c.PongWait = DefaultPongWait
	}
	if c.MinBackoff == 0 {
		c.MinBackoff = DefaultMinBackoff
	}
	if c.MaxBackoff == 0 {
		c.MaxBackoff = DefaultMaxBackoff
	}
	if c.DialTimeout == 0 {
		c.DialTimeout = DefaultDialTimeout
	}
	if c.Now == nil {
		c.Now = time.Now
	}
	if c.Log == nil {
		c.Log = slog.Default()
	}
	if c.Status == nil {
		c.Status = NewStatus()
	}
	if c.MinStatsInterval == 0 {
		c.MinStatsInterval = DefaultMinStatsInterval
	}
	if c.MinInventoryInterval == 0 {
		c.MinInventoryInterval = DefaultMinInventoryInterval
	}
	c.ensureChannels()
}

func gorillaDial(ctx context.Context, url string, header http.Header) (Conn, error) {
	conn, res, err := websocket.DefaultDialer.DialContext(ctx, url, header)
	if err != nil {
		if res != nil {
			// The status is the whole diagnosis for the common failures: 401
			// is a wrong or rotated secret, 404 a sink that is not a Lore.
			return nil, fmt.Errorf("%w (http %d)", err, res.StatusCode)
		}
		return nil, err
	}
	return conn, nil
}

// Run dials, holds, and redials until ctx ends, and returns as soon as it
// does: cancelling closes the open socket. It never returns early.
func (c *Client) Run(ctx context.Context) {
	c.defaults()
	// The watched units are read connected or not: a change while Lore is
	// unreachable is spooled and sent on the next connection.
	if c.Units != nil {
		if w, ok, _ := c.Store.LoadWelcome(); ok {
			c.SetWatchedUnits(w.WatchUnits)
		}
		go c.unitsLoop(ctx)
	}
	outage := false
	backoff := c.MinBackoff
	for ctx.Err() == nil {
		// Re-read before every dial: `set` and `clear` edit the file, and a
		// missed poke then costs one backoff step rather than a restart.
		cfg, ok, err := c.Store.Load()
		if err != nil {
			c.Log.Warn("connector config unreadable", "err", err)
			if !c.wait(ctx, c.MaxBackoff) {
				return
			}
			continue
		}
		if !ok {
			// Inert. No default sink: an unconfigured Bay dials nobody, and
			// waits here for a reload or the end of the process.
			c.Status.Down(nil)
			if !c.wait(ctx, 0) {
				return
			}
			continue
		}

		connected := c.session(ctx, cfg, &outage)
		if ctx.Err() != nil {
			return
		}
		if connected {
			// A session that got as far as connecting starts the backoff
			// over: the next failure is a new outage, not the same one.
			backoff = c.MinBackoff
		}
		if !c.wait(ctx, jitter(backoff)) {
			return
		}
		backoff = min(backoff*2, c.MaxBackoff)
	}
}

// session runs one connection from dial to drop. It reports whether the
// handshake succeeded, which is what resets the backoff.
func (c *Client) session(ctx context.Context, cfg Config, outage *bool) bool {
	url := SocketURL(cfg.Sink)
	header := http.Header{"Authorization": {"Bearer " + cfg.Secret}}

	dialCtx, cancel := context.WithTimeout(ctx, c.DialTimeout)
	conn, err := c.Dial(dialCtx, url, header)
	cancel()
	if err != nil {
		c.Status.Down(err)
		if !*outage {
			c.Log.Warn("lore connection down", "sink", cfg.Sink, "err", err)
			*outage = true
		} else {
			c.Log.Debug("lore dial failed", "sink", cfg.Sink, "err", err)
		}
		return false
	}

	c.eventsOK.Store(false)
	c.generation.Add(1)
	defer c.dropConn(conn)
	// Cancelling closes the socket. Nothing else wakes the read below, which
	// otherwise waits for a frame or the keepalive's deadline, 40 s out by
	// default; closed, it fails, sees ctx done, and the session ends.
	stop := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stop()
	c.Status.Up(c.Now())
	if *outage {
		c.Log.Info("lore connection restored", "sink", cfg.Sink)
		*outage = false
	} else {
		c.Log.Info("lore connected", "sink", cfg.Sink)
	}

	// The keepalive. A pong extends the read deadline; a ping that goes
	// unanswered lets the deadline expire, the read fails, and the session
	// ends here as a drop.
	deadline := func() {
		_ = conn.SetReadDeadline(c.Now().Add(c.PingInterval + c.PongWait))
	}
	deadline()
	conn.SetPongHandler(func(string) error {
		deadline()
		return nil
	})

	// The machine speaks first, and on the socket itself, before Send can
	// reach it: Lore drops a connection whose first frame is not hello. A
	// stats push on a kick left over from the last session's welcome, an ack
	// or an inventory, all from other goroutines, used to win that race
	// whenever the socket was published before hello went out (#Q5019).
	if err := conn.WriteJSON(map[string]string{"type": "hello"}); err != nil {
		c.dropWith(cfg, outage, err)
		return true
	}
	c.setConn(conn)

	pingCtx, stopPings := context.WithCancel(ctx)
	defer stopPings()
	go c.pingLoop(pingCtx, conn)
	go c.statsLoop(pingCtx)
	go c.eventsLoop(pingCtx)
	// A poke while connected (`bay connector set` to another Lore, or
	// `clear`) ends this session, so the next dial reads the file again.
	// Left to the wait between dials alone, a healthy session kept the old
	// sink until it happened to drop.
	reloaded := make(chan struct{})
	go func() {
		select {
		case <-pingCtx.Done():
		case <-c.Reload:
			close(reloaded)
			_ = conn.Close()
		}
	}()

	for {
		var frame serverFrame
		if err := conn.ReadJSON(&frame); err != nil {
			if ctx.Err() != nil {
				return true
			}
			select {
			case <-reloaded:
				c.Status.Down(nil)
				c.Log.Info("lore connector reloaded", "sink", cfg.Sink)
				return true
			default:
			}
			c.dropWith(cfg, outage, err)
			return true
		}
		deadline()
		c.dispatch(ctx, frame)
	}
}

func (c *Client) dropWith(cfg Config, outage *bool, err error) {
	c.Status.Down(err)
	if !*outage {
		c.Log.Warn("lore connection lost", "sink", cfg.Sink, "err", err)
		*outage = true
	}
}

func (c *Client) pingLoop(ctx context.Context, conn Conn) {
	ticker := time.NewTicker(c.PingInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			// WriteControl is safe beside a concurrent WriteJSON, which is
			// why the keepalive needs no share of the send lock.
			if err := conn.WriteControl(websocket.PingMessage, nil, c.Now().Add(c.PongWait)); err != nil {
				// A ping that cannot be written is a dead socket; closing
				// it unblocks the reader, which ends the session.
				_ = conn.Close()
				return
			}
		}
	}
}

func (c *Client) dispatch(ctx context.Context, frame serverFrame) {
	switch frame.Type {
	case "welcome", "config":
		if frame.Protocol != Protocol {
			// Kept going rather than dropped: a newer Lore still speaks the
			// fields this Bay knows, and refusing would take the machine off
			// the air over a version number.
			c.Log.Warn("lore speaks another protocol version; update bay",
				"lore", frame.Protocol, "bay", Protocol)
		}
		w := Welcome{
			HostID:               frame.Host.ID,
			Slug:                 frame.Host.Slug,
			DeployAllowed:        frame.DeployAllowed,
			JobsAllowed:          frame.JobsAllowed,
			StatsIntervalSeconds: frame.StatsIntervalSeconds,
			Features:             frame.Features,
			WatchUnits:           frame.WatchUnits,
			FrontDoor:            frame.FrontDoor,
			ReceivedAt:           c.Now(),
		}
		c.SetWatchedUnits(frame.WatchUnits)
		if err := c.Store.SaveWelcome(w); err != nil {
			c.Log.Warn("could not cache the welcome frame", "err", err)
		}
		c.Log.Info("lore "+frame.Type, "host", w.Slug,
			"deployAllowed", w.DeployAllowed, "jobsAllowed", w.JobsAllowed, "statsIntervalSeconds", w.StatsIntervalSeconds)
		if frame.StatsIntervalSeconds > 0 {
			c.statsSeconds.Store(int64(frame.StatsIntervalSeconds))
		}
		c.kickStats()
		// Both, on a welcome: a freshly enrolled machine shows its figure and
		// its app list within seconds rather than an interval later.
		c.KickInventory()
		if c.Handler != nil {
			c.Handler.Welcome(w)
		}
		c.eventsOK.Store(hasFeature(frame.Features, EventsFeature))
		// What happened while nobody was listening goes first thing.
		go c.flushEvents()
	case "command":
		cmd := Command{ID: frame.ID, Kind: frame.Kind, App: frame.App,
			Project:     frame.Project,
			Environment: frame.Environment, Artifact: frame.Artifact, Logs: frame.Logs,
			Stack: frame.Stack, Revision: frame.Revision, Routes: frame.Routes, Domains: frame.Domains, BaseDomain: frame.BaseDomain, Service: frame.Service,
			Tag: frame.Tag, Policy: frame.Policy, Restore: frame.Restore, Version: frame.Version,
			JobCommandID: frame.JobCommand, Message: frame.Message, Workspace: frame.Workspace,
			MaxJobs: frame.MaxJobs, MaxReadJobs: frame.MaxReadJobs, MaxChatJobs: frame.MaxChatJobs}
		if c.Handler == nil {
			// Refused with a reason rather than left to Lore's sweep: an
			// unacknowledged command reads as a dead machine, and this one
			// is very much alive.
			_ = c.Send(NewAck(cmd.ID, "failed", "", "this bay has no command executor"))
			return
		}
		go c.Handler.Command(ctx, cmd, c.sendAck)
	case FrontDoorTokenFrame:
		go c.frontDoorToken(ctx, frame.ID, frame.TunnelID, frame.Token)
	case "query":
		// "Tell me what you are running, now." Deliberately NOT a command:
		// it carries no id, gets no ack, never touches Outcomes, and above
		// all never goes through the executor's mutex, so a refresh arriving
		// during a long deploy answers immediately instead of queueing
		// behind it.
		//
		// The kick is the whole handling. The loop that already pushes on
		// the tick pushes now, the buffered channel coalesces a burst into
		// one, and the 5 s floor bounds what a Lore bug emitting a query per
		// second can cost this machine.
		c.KickInventory()
	default:
		c.Log.Debug("ignoring an unknown frame from lore", "type", frame.Type)
	}
}

/*
frontDoorToken hands a tunnel token to the handler and answers Lore.

On its own goroutine like a command: writing the token file and restarting
replicas must never block the read loop. The reason of a failure is the
handler's error, which never quotes the token (the handler's contract); the
token itself goes nowhere but the handler.
*/
func (c *Client) frontDoorToken(ctx context.Context, id, tunnelID, token string) {
	ack := FrontDoorAck{Type: FrontDoorAckFrame, ID: id, TunnelID: tunnelID, Status: "done"}
	handler, ok := c.Handler.(FrontDoorTokenHandler)
	var err error
	switch {
	case !ok:
		err = ErrNoFrontDoor
	case tunnelID == "" || token == "":
		err = errors.New("the token frame names no tunnel or carries no token")
	default:
		err = handler.FrontDoorToken(ctx, tunnelID, token)
	}
	if err != nil {
		ack.Status = "failed"
		ack.Reason = cut(redactToken(err.Error(), token), MaxAckReason)
		c.Log.Warn("front-door token refused", "tunnel", tunnelID, "err", ack.Reason)
	} else {
		c.Log.Info("front-door token stored", "tunnel", tunnelID)
		c.KickInventory()
	}
	if err := c.Send(ack); err != nil {
		c.Log.Debug("front-door ack not sent", "err", err)
	}
}

// redactToken removes a token from a message, should a handler ever quote it.
func redactToken(msg, token string) string {
	if token == "" {
		return msg
	}
	return strings.ReplaceAll(msg, token, "[token]")
}

// sendAck is Send narrowed to what an executor may say.
func (c *Client) sendAck(ack Ack) error { return c.Send(ack) }

// Send writes one frame on the open connection, serialised: gorilla allows one
// concurrent writer, and acks and stats come from different goroutines.
func (c *Client) Send(frame any) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.conn == nil {
		return ErrNotConnected
	}
	return c.conn.WriteJSON(frame)
}

// Generation is the number of connections held so far: it moves on every
// successful dial, and never otherwise.
func (c *Client) Generation() uint64 { return c.generation.Load() }

// Connected reports whether a socket is open right now.
func (c *Client) Connected() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.conn != nil
}

func (c *Client) setConn(conn Conn) {
	c.mu.Lock()
	c.conn = conn
	c.mu.Unlock()
}

func (c *Client) dropConn(conn Conn) {
	c.mu.Lock()
	if c.conn == conn {
		c.conn = nil
	}
	c.mu.Unlock()
	_ = conn.Close()
}

// wait sleeps for d, or until a reload poke or the end of the process. A zero
// d waits for the poke alone, which is how an unconfigured Bay idles.
func (c *Client) wait(ctx context.Context, d time.Duration) bool {
	var timer <-chan time.Time
	if d > 0 {
		t := time.NewTimer(d)
		defer t.Stop()
		timer = t.C
	}
	select {
	case <-ctx.Done():
		return false
	case <-c.Reload:
		return true
	case <-timer:
		return true
	}
}

// jitter returns a delay in [0, d]: full jitter, so a fleet that lost the same
// Lore at once does not redial it in lockstep.
func jitter(d time.Duration) time.Duration {
	if d <= 0 {
		return 0
	}
	return time.Duration(rand.Int64N(int64(d) + 1))
}

// decodeFrame is exposed for the tests that pin the wire format.
func decodeFrame(raw []byte) (serverFrame, error) {
	var f serverFrame
	err := json.Unmarshal(raw, &f)
	return f, err
}
