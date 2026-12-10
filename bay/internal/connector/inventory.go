package connector

/*
Inventory is everything this machine can say about itself in one frame: the
host in absolute units, and one row per instance it supervises.

Part of wire format v1, not a version of its own. There is no fleet in the
field to negotiate with, and an older Bay that never sends this reads to Lore
exactly like a machine that has not reported yet, which is a state the console
needs anyway.

The rows are the derived facts `bay status --json` already computes, plus the
raw ones it does not render. What stays OFF the wire is every rendered
duration ("3d", "12m"): Lore renders those from the timestamps in the viewer's
locale, and a duration frozen at push time would age on the page.
*/
type Inventory struct {
	Type string         `json:"type"`
	At   string         `json:"at"`
	Host Host           `json:"host"`
	Apps []InventoryApp `json:"apps"`
	// Stacks lists every stack environment; their members are rows of Apps
	// carrying `stack` and `service`. Additive: a Lore that does not know
	// stacks strips it.
	Stacks []InventoryStack `json:"stacks,omitempty"`
	// Jobs says whether and how this machine runs one-shot jobs. Absent when
	// no jobs user is configured, which Lore reads as a host that cannot run
	// one, whatever its switch says.
	Jobs *InventoryJobs `json:"jobs,omitempty"`
}

/*
InventoryJobs is the job runner as the machine reports it.

It runs jobs as a Unix user on this host, `user`. `running` is the job-run
command ids in progress, comma-joined. `tools` is what the
jobs user has on its PATH (#Q4220, #Q4639): each supported agent CLI, then
docker, node, bun, git, gh, playwright-cli, cf and lore, found or not, with a
version or the error of its version command.
Bay only reports them: the host's owner installs what the jobs need.
*/
type InventoryJobs struct {
	User string `json:"user,omitempty"`
	// AsSelf is true on a Bay running as a normal user, whose jobs run as
	// that same user (#Q4640): there is no jobs user to configure.
	AsSelf  bool            `json:"jobsAsSelf,omitempty"`
	Running string          `json:"running,omitempty"`
	Tools   []InventoryTool `json:"tools,omitempty"`
	// Sources is true on a bay that prepares a job's source, none, read or
	// write (#E173). Lore refuses a read or write job on a bay that does not
	// say so, rather than send a spec it would refuse as unreadable.
	Sources bool `json:"sources,omitempty"`
	// MaxJobs is how many jobs this machine runs at once, its
	// `--max-jobs` (#Q4249): Lore dispatches up to that many.
	MaxJobs int `json:"maxJobs,omitempty"`
	// MaxReadJobs is how many jobs that change no code it runs beside
	// them, its `--max-read-jobs` (#Q4525). A bay that reports none has one
	// limit for every job, MaxJobs.
	MaxReadJobs int `json:"maxReadJobs,omitempty"`
	// MaxChatJobs is how many chat sessions it runs beside read and write
	// jobs, its `--max-chat-jobs` (#Q4892). Absent on an older bay that has
	// no chat lane.
	MaxChatJobs int `json:"maxChatJobs,omitempty"`
	// Result is true on a bay whose job-run terminal ack carries the agent's
	// final reply (#Q4288), so Lore can tell a host that returns none.
	Result bool `json:"result,omitempty"`
	// GitHubTokens is true on a bay that runs a job with the GitHub token
	// its spec carries (#Q4361): Lore sends the token, and skips the jobs
	// user's gh sign-in, only to a bay that says so, since an older one
	// refuses a spec with a field it does not know.
	GitHubTokens bool `json:"githubTokens,omitempty"`
	// Lanes is true on a bay that claims a job in the lane its spec names
	// (#Q4586), so Lore and Bay count a job that changes code with no
	// source the same way. Lore sends `lane` only to a bay that says so.
	Lanes bool `json:"lanes,omitempty"`
	// AgentAccounts is true on a bay that signs a job's agent CLI in with
	// the agent account its spec carries (#Q4639), and redacts it from
	// everything it sends back. Lore sends `agentAccount` only to a bay that
	// says so; an older one refuses the field and uses the host's sign-in.
	AgentAccounts bool `json:"agentAccounts,omitempty"`
	// GitRemotes is true on a bay that prepares a job's source from any git
	// remote with the jobs user's own credentials (#Q4644), not GitHub alone.
	// Lore sends a non-GitHub repository only to a bay that says so.
	GitRemotes bool `json:"gitRemotes,omitempty"`
	// IdleGuard is true on a bay that pokes, then kills, an agent job silent
	// for its idle window (#Q4718), and reads the window from the spec's
	// `idleSeconds`. Lore sends the field only to a bay that says so.
	IdleGuard bool `json:"idleGuard,omitempty"`
}

/*
InventoryTool is one tool on the jobs user's PATH. `kind` is `agent` for an
agent CLI Bay has an adapter for (what a job's `agent` names), `tool` for
the others.
*/
type InventoryTool struct {
	Name    string `json:"name"`
	Kind    string `json:"kind"`
	Found   bool   `json:"found"`
	Version string `json:"version,omitempty"`
	Error   string `json:"error,omitempty"`
	// SignedIn is whether the tool says it is signed in (#Q4256), from its
	// own status command: absent when it has none, or none could be read.
	// Account is the account it names, when it names one.
	SignedIn *bool  `json:"signedIn,omitempty"`
	Account  string `json:"account,omitempty"`
	// Messages is true on an agent this bay can send a message while it
	// runs (#Q4456): Lore offers Poke on its jobs only.
	Messages bool `json:"messages,omitempty"`
	// Quota holds optional usage quota buckets reported by the CLI (#Q4877).
	Quota []ToolQuota `json:"quota,omitempty"`
	// Models holds optional live model choices reported by the CLI (#Q4877).
	Models []ToolModel `json:"models,omitempty"`
}

// ToolQuota is one usage quota bucket reported by an agent CLI (#Q4877).
type ToolQuota struct {
	Label       string `json:"label"`
	Group       string `json:"group,omitempty"`
	UsedPercent int    `json:"usedPercent"`
	ResetsAt    string `json:"resetsAt,omitempty"`
}

// ToolModel is one model choice reported live by an agent CLI (#Q4877).
type ToolModel struct {
	ID    string `json:"id"`
	Label string `json:"label,omitempty"`
}

// InventoryStack is one stack environment as the machine sees it.
type InventoryStack struct {
	Stack      string `json:"stack"`
	Env        string `json:"env"`
	Revision   int    `json:"revision"`
	Stopped    bool   `json:"stopped,omitempty"`
	BaseDomain string `json:"baseDomain,omitempty"`
	// TCP lists the public TCP ports it opened (x-lore.tcp).
	TCP []int `json:"tcp,omitempty"`
	// NotBackedUp names the environment's volumes no x-lore.backup hook
	// covers, so the console can say so as plainly as `bay status` does.
	NotBackedUp []string `json:"notBackedUp,omitempty"`
}

/*
InventoryApp is one instance as the machine sees it.

⚠️ Truth and intent are two columns. `running` and `state` are what systemd
reports right now; `stopped` is what somebody asked for and it is persisted.
`inactive` with `stopped` is a stop on purpose, `inactive` without it is a
process nobody asked to stop, and `failed` is a crash past its restart limit.
Collapsing them would make the console say "stopped" about an app that died.

⚠️ Every field the supervisor might not know is a pointer. `runner.Usage` is
legitimately nil for an unsupervised child process or an app that is not
running, and a zero there reads as a measurement: "0 restarts" is a claim,
absent is the truth.

`problems` travel verbatim and are shown verbatim, as the machine's own
report. Turning them into codes would mean changing `bay status --json`, whose
output is pinned; Lore draws its own localized badges from the booleans beside
them.

`runtime` is carried and never branched on, so a Docker instance renders the
day Bay ships that runner, with no schema change on either side.
*/
type InventoryApp struct {
	App     string   `json:"app"`
	Env     string   `json:"env"`
	Runtime string   `json:"runtime,omitempty"`
	Release string   `json:"release,omitempty"`
	Port    int      `json:"port,omitempty"`
	Domains []string `json:"domains,omitempty"`

	Running bool   `json:"running"`
	State   string `json:"state,omitempty"`
	Stopped bool   `json:"stopped,omitempty"`
	Static  bool   `json:"static,omitempty"`

	Restarts    *int     `json:"restarts,omitempty"`
	StartedAt   string   `json:"startedAt,omitempty"`
	MemoryBytes *int64   `json:"memoryBytes,omitempty"`
	CPUSeconds  *float64 `json:"cpuSeconds,omitempty"`
	Tasks       *int     `json:"tasks,omitempty"`

	Backups         bool   `json:"backups"`
	LastBackupAt    string `json:"lastBackupAt,omitempty"`
	BackupStale     bool   `json:"backupStale,omitempty"`
	LastBackupError string `json:"lastBackupError,omitempty"`
	// RestorePendingSince is set while the instance runs on a database Bay
	// created empty without checking its backups; pruning is paused for it.
	RestorePendingSince  string `json:"restorePendingSince,omitempty"`
	RestorePendingReason string `json:"restorePendingReason,omitempty"`
	// Backup is the whole backup picture of the instance: policy, bucket,
	// last run, catalog, last restore test and restore. Nil when Bay owns no
	// database for it (static site, BYO database). The flat fields above
	// stay for a Lore that does not read this block yet.
	Backup *InventoryBackup `json:"backup,omitempty"`

	LastRequestAt string `json:"lastRequestAt,omitempty"`
	Crons         int    `json:"crons,omitempty"`

	Problems []string `json:"problems"`

	// Stack, Service and ServiceKind are set on a stack member: the row is
	// service Service of Stack/Env, run by Bay ("app") or Compose ("service").
	Stack       string `json:"stack,omitempty"`
	Service     string `json:"service,omitempty"`
	ServiceKind string `json:"serviceKind,omitempty"`
}

/*
InventoryBackup is an instance's backups as the console shows them.

Timestamps, never durations (see inventoryRow), and bounded: at most 20
databases, 5 tables and 5 migration journals each, strings cut at 500
characters. Counts and sizes come from the last listing Bay stored, never
from an S3 call per push.
*/
type InventoryBackup struct {
	// State is the one word the console colours: unconfigured (no bucket),
	// restore-pending, off, failing, never, stale, ok.
	State  string                 `json:"state"`
	Policy *InventoryBackupPolicy `json:"policy,omitempty"`
	Target *InventoryBackupTarget `json:"target,omitempty"`
	// NextAt is when the schedule next takes one; empty when off.
	NextAt string `json:"nextAt,omitempty"`

	Last    *InventoryBackupRun     `json:"last,omitempty"`
	Failure *InventoryBackupFailure `json:"failure,omitempty"`
	Catalog *InventoryBackupCatalog `json:"catalog,omitempty"`
	Verify  *InventoryBackupVerify  `json:"verify,omitempty"`
	Restore *InventoryRestore       `json:"restore,omitempty"`

	RestorePending *InventoryRestorePending `json:"restorePending,omitempty"`
	// NotCovered is what a backup of this instance deliberately leaves out.
	NotCovered []string `json:"notCovered,omitempty"`
}

type InventoryBackupPolicy struct {
	Enabled     bool   `json:"enabled"`
	Schedule    string `json:"schedule"`
	Retention   string `json:"retention"`
	EverySecs   int64  `json:"everySeconds,omitempty"`
	Timezone    string `json:"timezone,omitempty"`
	OnDeploy    bool   `json:"onDeploy"`
	Prune       string `json:"prune,omitempty"`
	VerifyEvery int64  `json:"verifyEverySeconds,omitempty"`
	// Sources says which layer (builtin, global, app, operator) set each part.
	Sources map[string]string `json:"sources,omitempty"`
}

type InventoryBackupTarget struct {
	Status      string `json:"status"`
	Since       string `json:"since,omitempty"`
	LastProbeAt string `json:"lastProbeAt,omitempty"`
	LastError   string `json:"lastError,omitempty"`
	Bucket      string `json:"bucket,omitempty"`
}

type InventoryBackupRun struct {
	At          string              `json:"at"`
	Key         string              `json:"key"`
	Kind        string              `json:"kind,omitempty"`
	Trigger     string              `json:"trigger,omitempty"`
	Tag         string              `json:"tag,omitempty"`
	Release     string              `json:"release,omitempty"`
	RawBytes    int64               `json:"rawBytes,omitempty"`
	StoredBytes int64               `json:"storedBytes,omitempty"`
	DurationMs  int64               `json:"durationMs,omitempty"`
	Files       int                 `json:"files,omitempty"`
	Databases   []InventoryDatabase `json:"databases,omitempty"`
	Anomalies   []string            `json:"anomalies,omitempty"`
}

type InventoryDatabase struct {
	Path        string               `json:"path"`
	RawBytes    int64                `json:"rawBytes"`
	StoredBytes int64                `json:"storedBytes"`
	SHA256      string               `json:"sha256,omitempty"`
	Integrity   string               `json:"integrity,omitempty"`
	Tables      int                  `json:"tables"`
	Pages       int64                `json:"pages,omitempty"`
	PageSize    int64                `json:"pageSize,omitempty"`
	JournalMode string               `json:"journalMode,omitempty"`
	TopTables   []InventoryTableRows `json:"topTables,omitempty"`
	Migrations  []InventoryMigration `json:"migrations,omitempty"`
}

type InventoryTableRows struct {
	Table string `json:"table"`
	Rows  int64  `json:"rows"`
}

type InventoryMigration struct {
	Table string `json:"table"`
	Count int64  `json:"count"`
	Last  string `json:"last,omitempty"`
}

type InventoryBackupFailure struct {
	At          string `json:"at"`
	Stage       string `json:"stage,omitempty"`
	Message     string `json:"message"`
	Consecutive int    `json:"consecutive"`
}

type InventoryBackupCatalog struct {
	ListedAt   string `json:"listedAt"`
	Count      int    `json:"count"`
	TotalBytes int64  `json:"totalBytes"`
	OldestAt   string `json:"oldestAt,omitempty"`
	NewestAt   string `json:"newestAt,omitempty"`
}

type InventoryBackupVerify struct {
	At    string `json:"at"`
	Key   string `json:"key,omitempty"`
	OK    bool   `json:"ok"`
	Error string `json:"error,omitempty"`
}

type InventoryRestore struct {
	At            string `json:"at"`
	Key           string `json:"key,omitempty"`
	From          string `json:"from,omitempty"`
	Reason        string `json:"reason,omitempty"`
	Trigger       string `json:"trigger,omitempty"`
	Status        string `json:"status"`
	Error         string `json:"error,omitempty"`
	PreRestoreKey string `json:"preRestoreKey,omitempty"`
}

type InventoryRestorePending struct {
	Since  string `json:"since"`
	Reason string `json:"reason,omitempty"`
}
