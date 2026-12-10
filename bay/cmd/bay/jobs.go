package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/alepha-dev/bay/internal/connector"
)

/*
One-shot jobs (#Q3983): `job-run` and `job-cancel`.

A job is not an app. It runs once, to an exit, under a deadline, and its
output streams back as it happens. The first kind is an agent job: an agent
CLI run on a prompt in a workspace directory.

The runner is a host process (folio #F1531, the owner's choice of
2026-11-20), in a durable workspace, `~/bay-jobs/<project>/<workspace>`
(#Q4218): created on first use and kept. Bay prepares the code a job's source
asks for before the agent starts (sources.go, #E173): nothing, a read-only
checkout or a worktree, from one mirror of the project's repository; the
agent never clones. The agent CLI signs in with the job's agent account
(#Q4639).

Who it runs as (#Q4640). The host is trusted and its prompts are trusted:
whoever owns the host owns the projects that run on it, so the jobs user is a
guard against accidents (a job writing over Bay's files, a job as root), not
a security boundary:
  - Bay running as root (a server, the deploy role): jobs run as a dedicated
    user named in Bay's config (`bay config jobs --user bay-agent`), never
    root and never Bay's own;
  - Bay running as a normal user (`bay agent` on a desktop or a Mac): jobs run
    as that same user, with no jobs user to create.

⚠️ **There is no sandbox** (#E171). The job has that user's shell, network
and sign-ins: what bounds it is what the host's owner gives that user, and
Lore, which gives no agent text from outside the team before a member
trusted it.

What bounds it:
  - the host's switch, `jobsAllowed`, off by default, from the welcome frame;
  - two host-wide limits on running jobs, one per lane (#Q4525): the jobs
    that change code (`bay config jobs --max-jobs`, 1 by default), and the
    others, which read it or take none (`--max-read-jobs`, 8 by default);
    and one job at a time per workspace, held by a lock file under Bay's
    root that a dead Bay releases;
  - a job never takes the machine mutex deploys serialise on, so a long
    agent run never holds a deploy back;
  - the spec is validated before anything runs (jobspec.go), and the command
    line is built here from its fields;
  - a timeout kills the whole process group and acks `timed_out`; a cancel
    does the same and acks `cancelled`.
*/

// jobsConfigFile holds the jobs user, under Bay's root.
const jobsConfigFile = "jobs.json"

type jobsConfig struct {
	// User is the jobs user of a Bay running as root. A Bay running as a
	// normal user runs jobs as itself and names none (#Q4640).
	User string `json:"user,omitempty"`
	// Path is the PATH a job runs with, before the adapters' home bins
	// (#Q4640): install.sh records the installing shell's, `bay config jobs
	// --path` changes it; the adapters' home bins follow it. Empty, the fixed
	// list (defaultJobPath).
	Path string `json:"path,omitempty"`
	// MaxJobs is how many jobs this machine runs at once (#Q4218); zero is
	// one, today's behaviour.
	MaxJobs int `json:"maxJobs,omitempty"`
	// MaxReadJobs is how many jobs that change no code this machine runs at
	// once, beside the MaxJobs that do (#Q4525); zero is defaultMaxReadJobs.
	MaxReadJobs int `json:"maxReadJobs,omitempty"`
	// MaxChatJobs is how many chat sessions this machine runs at once, beside
	// read and write jobs (#Q4892); zero is defaultMaxChatJobs.
	MaxChatJobs int `json:"maxChatJobs,omitempty"`
	// FetchTTLSeconds is how long a fetch of a project's mirror is good for
	// (#Q4245); absent is 30 s, zero fetches before every job.
	FetchTTLSeconds *int `json:"fetchTTLSeconds,omitempty"`
	// CopilotHost is the GitHub host Copilot jobs sign in to (#Q4653), set
	// as COPILOT_GH_HOST on their runs only: a company on GitHub Enterprise
	// Cloud with data residency names its `<tenant>.ghe.com`. A host serves
	// one company, so it is the host's, not the agent account's. Empty is
	// github.com, Copilot's own default.
	CopilotHost string `json:"copilotHost,omitempty"`
}

// maxJobsCeiling bounds `--max-jobs`: each job is an agent CLI with its own
// memory, and a host is one machine.
const maxJobsCeiling = 16

// defaultMaxReadJobs is the read lane's width on a host that set none: such
// a job is an agent CLI waiting on its model, and costs the machine little.
const defaultMaxReadJobs = 8

// defaultMaxChatJobs is the chat lane's width on a host that set none (#Q4892).
const defaultMaxChatJobs = 4

// jobsLimit is the number of jobs changing code this machine may run at once:
// the write lane's width.
func (c jobsConfig) jobsLimit() int {
	if c.MaxJobs < 1 {
		return 1
	}
	return c.MaxJobs
}

// readJobsLimit is the number of other jobs it may run beside them: the read
// lane's width.
func (c jobsConfig) readJobsLimit() int {
	if c.MaxReadJobs < 1 {
		return defaultMaxReadJobs
	}
	return c.MaxReadJobs
}

// chatJobsLimit is the number of chat sessions it may run beside read and
// write jobs: the chat lane's width (#Q4892).
func (c jobsConfig) chatJobsLimit() int {
	if c.MaxChatJobs < 1 {
		return defaultMaxChatJobs
	}
	return c.MaxChatJobs
}

func loadJobsConfig(root string) (jobsConfig, error) {
	var cfg jobsConfig
	raw, err := os.ReadFile(filepath.Join(root, jobsConfigFile))
	if os.IsNotExist(err) {
		return cfg, nil
	}
	if err != nil {
		return cfg, err
	}
	return cfg, json.Unmarshal(raw, &cfg)
}

func saveJobsConfig(root string, cfg jobsConfig) error {
	raw, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return err
	}
	if err := os.MkdirAll(root, 0o755); err != nil {
		return err
	}
	tmp := filepath.Join(root, jobsConfigFile+".tmp")
	if err := os.WriteFile(tmp, raw, 0o644); err != nil {
		return err
	}
	return os.Rename(tmp, filepath.Join(root, jobsConfigFile))
}

const jobsUsage = "usage: bay config jobs [--user NAME (root only) | --clear] [--path PATH | --path-reset] [--max-jobs N] [--max-read-jobs N] [--max-chat-jobs N] [--fetch-ttl DURATION] [--copilot-host HOST | --copilot-host-reset] [--root DIR]"

// jobsDefaultRoot is where a job's config lives when nothing names a root:
// the daemon's root under root, the user's own state otherwise, where `bay
// agent` keeps its state (#Q4640).
func jobsDefaultRoot() string {
	if os.Geteuid() == 0 {
		return defaultRoot
	}
	return agentDefaultRoot()
}

// cmdConfigJobs is `bay config jobs`: the Unix user jobs run as (a Bay
// running as root only), their PATH and their limits. Read on every job, so
// it needs no restart.
func cmdConfigJobs(args []string) error {
	root, _, err := resolveReachableRoot(args, jobsDefaultRoot())
	if err != nil {
		return err
	}
	cfg, err := loadJobsConfig(root)
	if err != nil {
		return err
	}
	var name string
	clear, changed := false, false
	for i := 0; i < len(args); i++ {
		value := func() (string, error) {
			if i+1 >= len(args) {
				return "", errors.New(jobsUsage)
			}
			i++
			return args[i], nil
		}
		switch args[i] {
		case "--user":
			if name, err = value(); err != nil {
				return err
			}
		case "--clear":
			clear = true
		case "--path":
			raw, err := value()
			if err != nil {
				return err
			}
			path, err := cleanJobPath(raw)
			if err != nil {
				return err
			}
			cfg.Path, changed = path, true
		case "--path-reset":
			cfg.Path, changed = "", true
		case "--max-jobs":
			raw, err := value()
			if err != nil {
				return err
			}
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 || n > maxJobsCeiling {
				return fmt.Errorf("--max-jobs is a number from 1 to %d", maxJobsCeiling)
			}
			cfg.MaxJobs, changed = n, true
		case "--max-read-jobs":
			raw, err := value()
			if err != nil {
				return err
			}
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 || n > maxJobsCeiling {
				return fmt.Errorf("--max-read-jobs is a number from 1 to %d", maxJobsCeiling)
			}
			cfg.MaxReadJobs, changed = n, true
		case "--max-chat-jobs":
			raw, err := value()
			if err != nil {
				return err
			}
			n, err := strconv.Atoi(raw)
			if err != nil || n < 1 || n > maxJobsCeiling {
				return fmt.Errorf("--max-chat-jobs is a number from 1 to %d", maxJobsCeiling)
			}
			cfg.MaxChatJobs, changed = n, true
		case "--fetch-ttl":
			raw, err := value()
			if err != nil {
				return err
			}
			n, err := parseFetchTTL(raw)
			if err != nil {
				return err
			}
			cfg.FetchTTLSeconds, changed = &n, true
		case "--copilot-host":
			raw, err := value()
			if err != nil {
				return err
			}
			host, err := cleanCopilotHost(raw)
			if err != nil {
				return err
			}
			cfg.CopilotHost, changed = host, true
		case "--copilot-host-reset":
			cfg.CopilotHost, changed = "", true
		case "--root", "--control-socket":
			// Read by resolveRoot, or not needed: the file is read per job.
			i++
		default:
			return errors.New(jobsUsage)
		}
	}
	if clear {
		if name != "" || changed {
			return errors.New(jobsUsage)
		}
		if err := saveJobsConfig(root, jobsConfig{}); err != nil {
			return err
		}
		fmt.Println("jobs config cleared: this bay refuses every job")
		return nil
	}
	if name == "" && !changed {
		return errors.New(jobsUsage)
	}
	root0 := os.Geteuid() == 0
	if name != "" {
		if !root0 {
			// A normal user cannot become another one: jobs run as Bay's own
			// user (#Q4640).
			return errors.New("--user is for a bay running as root: a bay running as you runs its jobs as you")
		}
		u, err := user.Lookup(name)
		if err != nil {
			return fmt.Errorf("no Unix user %q on this host: create it first (useradd --create-home %s)", name, name)
		}
		if err := checkJobsUser(u, os.Getuid()); err != nil {
			return err
		}
		cfg.User = name
	}
	if root0 && cfg.User == "" {
		return errors.New("jobs need a jobs user when bay runs as root: --user NAME")
	}
	if err := saveJobsConfig(root, cfg); err != nil {
		return err
	}
	who := cfg.User
	if !root0 {
		if me, err := user.Current(); err == nil {
			who = me.Username
		}
	}
	fmt.Printf("jobs run as %s, %d changing code, %d others and %d chat at a time, in workspaces under ~%s/bay-jobs; a mirror fetch is good for %s\n", who, cfg.jobsLimit(), cfg.readJobsLimit(), cfg.chatJobsLimit(), who, cfg.fetchTTL())
	if cfg.Path != "" {
		fmt.Printf("  their PATH: %s, then the agent CLIs' own directories\n", cfg.Path)
	} else {
		fmt.Println("  their PATH: the fixed list (bay doctor shows it); bay config jobs --path \"$PATH\" sets yours")
	}
	if cfg.CopilotHost != "" {
		fmt.Printf("  copilot jobs sign in to %s\n", cfg.CopilotHost)
	}
	fmt.Printf("  %s and git must be on that PATH: bay doctor lists what it finds\n", strings.Join(adapterNames(), ", "))
	fmt.Println("  ⚠ a host that runs process jobs should do nothing else: no production app, no other project's secrets")
	return nil
}

// cleanCopilotHost checks the GitHub host Copilot jobs sign in to (#Q4653): a
// bare hostname (`acme.ghe.com`), lower-cased, with no scheme, port or path,
// since it lands in a job's environment as is.
func cleanCopilotHost(raw string) (string, error) {
	host := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(raw), "."))
	bad := fmt.Errorf("--copilot-host is a hostname, such as acme.ghe.com: %q is not one", raw)
	if len(host) > 253 || !strings.Contains(host, ".") {
		return "", bad
	}
	for _, label := range strings.Split(host, ".") {
		if label == "" || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return "", bad
		}
		for _, c := range label {
			if !(c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
				return "", bad
			}
		}
	}
	return host, nil
}

// cleanJobPath checks a PATH a job runs with: absolute directories only, no
// empty entry (which would mean the job's own directory), deduplicated.
func cleanJobPath(raw string) (string, error) {
	var dirs []string
	seen := map[string]bool{}
	for _, dir := range strings.Split(raw, ":") {
		if dir == "" {
			continue
		}
		if !filepath.IsAbs(dir) || strings.ContainsAny(dir, "\x00\n") {
			// A shell's PATH may hold `.` or a literal `~/bin`: left out,
			// never a reason to refuse the rest (install.sh passes $PATH).
			continue
		}
		if !seen[dir] {
			seen[dir] = true
			dirs = append(dirs, filepath.Clean(dir))
		}
	}
	if len(dirs) == 0 {
		return "", errors.New("--path names no directory: --path-reset goes back to the fixed list")
	}
	return strings.Join(dirs, ":"), nil
}

// jobsLimits is the `jobs-limits` command (#Q4543): Lore's ask to set the
// two lane widths, written to jobs.json through the same save path and
// within the same bounds as `bay config jobs --max-jobs N --max-read-jobs N`,
// so a value set on the machine and one set from Lore are the same fact.
// The inventory `finish` pushes after it says the new widths; the next job
// reads the file again, so nothing restarts.
func (a *actions) jobsLimits(cmd connector.Command) (status, step, reason string) {
	if cmd.App != "" || cmd.Environment != "" {
		return "failed", "", "a jobs-limits names maxJobs, maxReadJobs or maxChatJobs, and no app or environment"
	}
	if cmd.MaxJobs == 0 && cmd.MaxReadJobs == 0 && cmd.MaxChatJobs == 0 {
		return "failed", "", "a jobs-limits names maxJobs, maxReadJobs or maxChatJobs"
	}
	if cmd.MaxJobs != 0 && (cmd.MaxJobs < 1 || cmd.MaxJobs > maxJobsCeiling) {
		return "failed", "", fmt.Sprintf("maxJobs is a number from 1 to %d", maxJobsCeiling)
	}
	if cmd.MaxReadJobs != 0 && (cmd.MaxReadJobs < 1 || cmd.MaxReadJobs > maxJobsCeiling) {
		return "failed", "", fmt.Sprintf("maxReadJobs is a number from 1 to %d", maxJobsCeiling)
	}
	if cmd.MaxChatJobs != 0 && (cmd.MaxChatJobs < 1 || cmd.MaxChatJobs > maxJobsCeiling) {
		return "failed", "", fmt.Sprintf("maxChatJobs is a number from 1 to %d", maxJobsCeiling)
	}
	jobsConfigMu.Lock()
	defer jobsConfigMu.Unlock()
	cfg, err := loadJobsConfig(a.s.root)
	if err != nil {
		return "failed", "", "jobs.json is unreadable: " + err.Error()
	}
	if cfg.User == "" && a.jobs != nil && a.jobs.runner.switchUser {
		// The same refusal as `bay config jobs` without a user: a root Bay
		// with no jobs user runs no job, and its limits would mean nothing.
		return "failed", "", "this bay has no jobs user: bay config jobs --user NAME first"
	}
	if cmd.MaxJobs != 0 {
		cfg.MaxJobs = cmd.MaxJobs
	}
	if cmd.MaxReadJobs != 0 {
		cfg.MaxReadJobs = cmd.MaxReadJobs
	}
	if cmd.MaxChatJobs != 0 {
		cfg.MaxChatJobs = cmd.MaxChatJobs
	}
	if err := saveJobsConfig(a.s.root, cfg); err != nil {
		return "failed", "", "could not write jobs.json: " + err.Error()
	}
	return "done", "", fmt.Sprintf("%d changing code and %d others, %d chat at a time", cfg.jobsLimit(), cfg.readJobsLimit(), cfg.chatJobsLimit())
}

// jobsConfigMu serialises the jobs-limits commands' read-modify-write of
// jobs.json within this process.
var jobsConfigMu sync.Mutex

// checkJobsUser refuses a jobs user that would give a job more than a
// dedicated account: root, or the user Bay itself runs as.
func checkJobsUser(u *user.User, selfUID int) error {
	uid, err := strconv.Atoi(u.Uid)
	if err != nil {
		return fmt.Errorf("the user %s has no numeric uid", u.Username)
	}
	if uid == 0 {
		return fmt.Errorf("jobs never run as root: name a dedicated user instead of %s", u.Username)
	}
	if uid == selfUID {
		return fmt.Errorf("jobs never run as the user bay runs as (%s): name a dedicated user", u.Username)
	}
	return nil
}

/*
processRunner runs a job on this host: as the jobs user when Bay is root, as
Bay's own user otherwise (#Q4640).

The fields after `root` are seams for the tests. In production they are what
the process is, and the checks hold.
*/
type processRunner struct {
	root string
	// selfUID is the uid Bay runs as.
	selfUID int
	// switchUser is whether Bay runs as root, and so runs a job as the
	// configured jobs user; without it, a job runs as Bay's own user.
	switchUser bool
	// jobsBase overrides where job directories go (a test's temp dir, or a
	// dev build's root); empty is `<home>/bay-jobs`.
	jobsBase string
	// pathDirs is a job's PATH, for a user's home.
	pathDirs func(home string) []string
	// killGrace is how long a killed job gets between SIGTERM and SIGKILL.
	killGrace time.Duration
	// waitDelay is how long Bay keeps reading a process's output once the
	// process itself exited (#Q4718): a descendant that left the process
	// group still holds the pipes, and without this bound Wait never
	// returns, nor the job with it.
	waitDelay time.Duration
	// settingsFiles is where the agent CLI's settings live, for a user's
	// home: read for a credential that would win over the job's agent
	// account (#Q4639).
	settingsFiles func(home string) []string
	// copilotHome is the jobs user's Copilot directory (#Q4647), a test's own.
	copilotHome func(home string) string
}

func newProcessRunner(root string) *processRunner {
	r := &processRunner{root: root, selfUID: os.Getuid(), switchUser: os.Getuid() == 0,
		killGrace: 10 * time.Second, waitDelay: 10 * time.Second, settingsFiles: claudeSettingsFiles, copilotHome: copilotHomeOf}
	r.pathDirs = r.configuredPath
	if version == "dev" && !r.switchUser {
		// A Bay built from source, run as a user (Lore's e2e suite): its
		// workspaces under its own root, never in the developer's home.
		r.jobsBase = filepath.Join(root, "dev-jobs")
	}
	return r
}

/*
configuredPath is the PATH a job runs with (#Q4640): the PATH recorded in the
jobs config (the installing shell's, or `bay config jobs --path`) first, as
the member chose it, then the agents' home bins it lacks (where their
installers put them for one user); or the fixed list when none was recorded.
*/
func (r *processRunner) configuredPath(home string) []string {
	cfg, _ := loadJobsConfig(r.root)
	if cfg.Path == "" {
		return defaultJobPath(home)
	}
	out := []string{}
	seen := map[string]bool{}
	for _, dir := range strings.Split(cfg.Path, ":") {
		if dir != "" && !seen[dir] {
			seen[dir] = true
			out = append(out, dir)
		}
	}
	for _, dir := range jobPathOf(home, nil) {
		if !seen[dir] {
			seen[dir] = true
			out = append(out, dir)
		}
	}
	return out
}

// defaultJobPath is the PATH of a job when none was recorded: the adapters'
// home bins, then the system's.
func defaultJobPath(home string) []string {
	return jobPathOf(home, []string{"/usr/local/bin", "/usr/bin", "/bin"})
}

// jobPathOf is the adapters' home bins, then dirs, each once.
func jobPathOf(home string, dirs []string) []string {
	var out []string
	seen := map[string]bool{}
	add := func(dir string) {
		if dir != "" && !seen[dir] {
			seen[dir] = true
			out = append(out, dir)
		}
	}
	for _, name := range adapterNames() {
		for _, rel := range agentAdapters[name].HomeBin {
			add(filepath.Join(home, rel))
		}
	}
	for _, dir := range dirs {
		add(dir)
	}
	return out
}

// jobsUser resolves the user a job runs as and refuses one that may not run
// a job. The reason is what the failed ack says.
func (r *processRunner) jobsUser() (*user.User, error) {
	cfg, err := loadJobsConfig(r.root)
	if err != nil {
		return nil, fmt.Errorf("the jobs config is unreadable: %w", err)
	}
	if !r.switchUser {
		// Not root: jobs run as Bay's own user (#Q4640).
		me, err := user.Current()
		if err != nil {
			return nil, fmt.Errorf("bay cannot tell which user it runs as: %w", err)
		}
		if cfg.User != "" && cfg.User != me.Username {
			return nil, fmt.Errorf("bay runs as %s and cannot run a job as %s: a jobs user is for a bay running as root (bay config jobs --clear)", me.Username, cfg.User)
		}
		return me, nil
	}
	if cfg.User == "" {
		return nil, errors.New("this bay runs as root and has no jobs user: its operator runs `bay config jobs --user <name>` with a dedicated Unix user first (sudo bay jobs setup)")
	}
	u, err := user.Lookup(cfg.User)
	if err != nil {
		return nil, fmt.Errorf("the jobs user %q does not exist on this host", cfg.User)
	}
	if err := checkJobsUser(u, r.selfUID); err != nil {
		return nil, err
	}
	return u, nil
}

// lookPath finds a binary in the job's PATH.
func (r *processRunner) lookPath(home, name string) (string, error) {
	for _, dir := range r.pathDirs(home) {
		p := filepath.Join(dir, name)
		if info, err := os.Stat(p); err == nil && info.Mode().IsRegular() && info.Mode()&0o111 != 0 {
			return p, nil
		}
	}
	return "", fmt.Errorf("%s is not on the jobs user's PATH (%s)", name, strings.Join(r.pathDirs(home), ":"))
}

// jobEnv is the whole environment a job runs with: nothing of Bay's.
func (r *processRunner) jobEnv(u *user.User, extra ...string) []string {
	env := []string{
		"HOME=" + u.HomeDir,
		"USER=" + u.Username,
		"LOGNAME=" + u.Username,
		"PATH=" + strings.Join(r.pathDirs(u.HomeDir), ":"),
		"LANG=C.UTF-8",
		// Nobody answers a prompt: git and the like fail rather than wait.
		"GIT_TERMINAL_PROMPT=0",
		"CI=1",
	}
	return append(env, extra...)
}

/*
command prepares a process as the jobs user, in its own process group so a
kill reaches everything it started.

Everything but the descendants that left the group (#Q4718): a `setsid`, a
daemon, a detached background task keeps running after the kill, and keeps
the job's stdout and stderr open. Those are Go writers, not files, so Wait
waits for their copy to reach EOF, which never comes while such a process
lives: the job then outlived its own deadline by hours. WaitDelay bounds
that wait once the process itself has exited, killed or not.
*/
func (r *processRunner) command(ctx context.Context, u *user.User, dir, bin string, args []string, env []string) (*exec.Cmd, error) {
	cmd := exec.Command(bin, args...)
	cmd.Dir = dir
	cmd.Env = env
	cmd.WaitDelay = r.waitDelay
	attr, err := jobSysProcAttr(u, r.switchUser)
	if err != nil {
		return nil, err
	}
	cmd.SysProcAttr = attr
	return cmd, nil
}

// base is where this runner's workspaces live: `<home>/bay-jobs`, or the
// override a test or a dev build sets.
func (r *processRunner) base(u *user.User) string {
	if r.jobsBase != "" {
		return r.jobsBase
	}
	return filepath.Join(u.HomeDir, "bay-jobs")
}

/*
workspaceDir makes sure a job's workspace exists, and answers its path.

The directories are made BY THE JOBS USER (`mkdir -p` run as it), never by
Bay as root: everything under the base is that user's to change, so a
directory Bay created there and then chowned could be a symlink the user
planted, and root would give it whatever the link names.
*/
func (r *processRunner) workspaceDir(ctx context.Context, u *user.User, project, workspace string) (string, error) {
	dir := filepath.Join(r.base(u), project, workspace)
	if err := r.asJobsUser(ctx, u, "mkdir", "-p", "-m", "700", "--", dir); err != nil {
		return "", fmt.Errorf("could not create the workspace %s/%s: %w", project, workspace, err)
	}
	return dir, nil
}

// asJobsUser runs one short system command as the jobs user, for the
// filesystem work Bay does in that user's tree.
func (r *processRunner) asJobsUser(ctx context.Context, u *user.User, name string, args ...string) error {
	bin, err := exec.LookPath(name)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd, err := r.command(ctx, u, u.HomeDir, bin, args, r.jobEnv(u))
	if err != nil {
		return err
	}
	var out strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &out
	code, err := r.wait(ctx, cmd)
	if err != nil {
		return err
	}
	if code != nil && *code != 0 {
		return fmt.Errorf("%s exited with status %d: %s", name, *code, cut(strings.TrimSpace(out.String()), 300))
	}
	return nil
}

/*
run executes one job to its end. It returns the exit code when the process
ran to an exit, and the error that stopped it otherwise; the caller tells a
timeout and a cancel apart by the context.

An agent job runs in its workspace, held for the run by the workspace lock,
and leaves it as the agent left it. A check runs in the jobs user's home.
*/
func (r *processRunner) run(ctx context.Context, id string, spec jobSpec, log *jobLog, input *jobInput) (exitCode *int, out jobOutcome, err error) {
	u, err := r.jobsUser()
	if err != nil {
		return nil, out, err
	}
	adapter, err := adapterFor(spec.Agent)
	if err != nil {
		return nil, out, err
	}
	bin, err := r.lookPath(u.HomeDir, adapter.Binary)
	if err != nil {
		return nil, out, fmt.Errorf("the agent CLI %s is not installed for %s: %w", adapter.Binary, u.Username, err)
	}
	if spec.AgentAccount != nil && adapter.Name == "claude" && r.settingsFiles != nil {
		// The account is the job's sign-in, and nothing of the host's may
		// silently take its place (#Q4639).
		if why := claudeSettingsOverride(r.settingsFiles(u.HomeDir), spec.AgentAccount.Env); why != "" {
			return nil, out, errors.New(why)
		}
	}
	if adapter.Name == "copilot" && spec.Kind == jobKindAgent {
		// No model provider of the host's in place of Copilot's (#Q4647).
		if why := copilotProviderOverride(r.copilotHome(u.HomeDir)); why != "" {
			return nil, out, errors.New(why)
		}
	}
	// A tool the job needs and that says it is signed out fails it now,
	// before any git and before its agent starts (#Q4256).
	if err := r.requireSignedIn(ctx, u, spec); err != nil {
		return nil, out, err
	}
	dir := u.HomeDir
	// The job's GitHub credential (#Q4361): written before any git, carried
	// to every git and gh call through ctx, renewed while the job runs, and
	// removed with it.
	creds, dropCreds, err := r.prepareCredentials(ctx, u, id, spec.GitHub)
	if err != nil {
		return nil, out, err
	}
	defer dropCreds()
	if creds != nil {
		ctx = withJobCredentials(ctx, creds)
		renewCtx, stopRenew := context.WithCancel(ctx)
		defer stopRenew()
		go creds.keepFresh(renewCtx, tokenRenewerOf(ctx), log, time.Now)
	}
	if spec.Kind == jobKindAgent {
		if spec.Source.mode() == sourceRead {
			// Deferred first, so it runs last: once the run ended and its
			// holds are gone, the trees nobody reads any more, on a clock of
			// their own.
			defer func() {
				cleanCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 2*time.Minute)
				defer cancel()
				r.cleanTrees(cleanCtx, u, spec.Project)
			}()
		}
		var prepared preparedSource
		if dir, prepared, err = r.prepareWorkspace(ctx, u, spec, log); err != nil {
			return nil, out, err
		}
		out.Commit = prepared.Commit
		// Released whatever the run's end, a timeout or a cancel included;
		// a write job's worktree is removed or kept then, and says which.
		defer func() { out.Warning = prepared.release() }()
	}

	run := agentRunOf(spec)
	env := append(r.jobEnv(u), adapter.Env...)
	if adapter.Name == "copilot" {
		// The host's GitHub, for Copilot alone (#Q4653): never GH_HOST, which
		// gh and git in the job would read too.
		if cfg, _ := loadJobsConfig(r.root); cfg.CopilotHost != "" {
			env = append(env, "COPILOT_GH_HOST="+cfg.CopilotHost)
		}
	}
	if spec.Kind == jobKindAgent && !adapter.ACP {
		// The key in the environment only, where the adapter's MCP config
		// expands it: never on a command line `ps` shows. An ACP run takes
		// it in the protocol instead (jobacp.go), out of the environment its
		// tools see.
		env = append(env, jobKeyEnv+"="+spec.Key)
	}
	if spec.AgentAccount != nil {
		// The agent account (#Q4639), in the agent's environment only: never
		// on its command line, never in a file. The log already leaves it out.
		env = append(env, spec.AgentAccount.Env+"="+spec.AgentAccount.Value)
	}
	if creds != nil {
		env = append(env, creds.agentEnv(r.pathDirs(u.HomeDir))...)
	}
	if adapter.Prepare != nil {
		extra, cleanup, err := adapter.Prepare(run)
		if err != nil {
			return nil, out, fmt.Errorf("could not prepare the %s run: %w", adapter.Name, err)
		}
		defer cleanup()
		env = append(env, extra...)
	}
	cmd, err := r.command(ctx, u, dir, bin, adapter.Args(run), env)
	if err != nil {
		return nil, out, err
	}
	cmd.Stdout = log.writer("stdout")
	cmd.Stderr = log.writer("stderr")
	// The reply is read from the stream as it passes, before the log's cap
	// (#Q4288): an agent job's only, a check's answer is its exit.
	var scanner *resultScanner
	// An agent's stdout is spooled with its image bodies cut out (#Q4455),
	// while the scanner reads the stream untouched.
	var stripper *imageStripper
	if spec.Kind == jobKindAgent {
		stripper = newImageStripper(log.writer("stdout"))
		cmd.Stdout = stripper
	}
	if spec.Kind == jobKindAgent && adapter.Result != nil {
		scanner = newResultScanner(adapter.Result())
		cmd.Stdout = teeWriter{stripper, scanner}
	}
	// The idle guard (#Q4718): created before the chat session hooks so they
	// can pause it between turns (#Q4892) and resume it on each new turn.
	isChat := spec.Kind == jobKindAgent && spec.lane() == jobLaneChat
	var guard *idleGuard
	if spec.Kind == jobKindAgent && (spec.Output != "json" || adapter.ACP) {
		guard = newIdleGuard(spec.idleSeconds(), log, input.send)
	}
	// An agent driven over ACP (#Q4647): Bay is its client on its stdin and
	// stdout, and its own lines join the log between the agent's.
	var acp *acpClient
	var merger *lineMerger
	if spec.Kind == jobKindAgent && adapter.ACP {
		// A chat turn streams its reply from the log: unmerged (#Q4910).
		merger = &lineMerger{w: stripper, passChunks: isChat}
		acpModel := ""
		if adapter.ACPModel {
			acpModel = run.Model
		}
		acp = newACPClient(merger, dir, run.Prompt, run.MCPURL, spec.Key, acpModel)
		if isChat {
			acp.keepOpen = true
			acp.idleWait = time.Duration(defaultChatIdleSeconds) * jobSecond
			acp.logNote = log.Note
			if guard != nil {
				acp.onTurnEnd = guard.pause
				acp.onTurnStart = guard.resume
			}
		}
		keep := ""
		if run.SessionID != "" {
			keep = acpSessions(r.root, spec.Project, run.SessionID)
			if run.Resume {
				// Used again, before any prune reads its age: another
				// job's prune keeps it another retention too.
				(&acpSession{file: keep}).touch(time.Now())
			}
		}
		// Sessions unused for a month go (with any matching Copilot
		// session-state dir under copilotHome, so an Antigravity prune never
		// orphans a Copilot session under !switchUser, #Q4818, #Q4877); this
		// job's own is kept whatever its age.
		copilotHome := r.copilotHome(u.HomeDir)
		if n := pruneACPSessions(r.root, copilotHome, acpSessionRetention, time.Now(), keep, r.switchUser); n > 0 {
			log.Note(fmt.Sprintf("pruned %d ACP session(s) unused for %d days", n, int(acpSessionRetention.Hours()/24)))
		}
		if run.SessionID != "" {
			acp.session = &acpSession{file: keep, resume: run.Resume}
			if run.Resume && acp.session.agentID() == "" {
				// Never recorded: started on another bay, or its
				// `session/new` never answered. A new conversation, recorded
				// under the same id, rather than a member's turn failed.
				acp.session.resume = false
				log.Note("no conversation " + run.SessionID + " recorded on this bay: a new one starts")
			}
		}
		var logged io.Writer = merger
		if scanner != nil {
			logged = teeWriter{merger, scanner}
		}
		cmd.Stdout = teeWriter{logged, acp}
		defer acp.close()
		if input != nil {
			input.openACP(acp)
		}
		if adapter.Name == "copilot" {
			if names := copilotHostMCPServers(r.copilotHome(u.HomeDir)); len(names) > 0 {
				// The host's own servers load beside Lore's: no flag keeps them
				// out (#Q4645), so the log names them.
				log.Note("the jobs user's Copilot MCP servers load beside Lore's: " + strings.Join(names, ", "))
			}
		}
	}
	// A run that takes messages (#Q4456) has its prompt on stdin, which
	// stays open until a turn ends with no background task left.
	var stdin io.WriteCloser
	// waitCtx ends the wait: the idle guard stops it on a hang (#Q4718), the
	// finishing grace on a CLI that outlives its last turn (#Q4918).
	waitCtx, stopWait := context.WithCancelCause(ctx)
	defer stopWait(nil)
	if acp != nil {
		if stdin, err = cmd.StdinPipe(); err != nil {
			return nil, out, err
		}
	}
	if run.Input && input != nil {
		if stdin, err = cmd.StdinPipe(); err != nil {
			return nil, out, err
		}
		defer input.close()
		closer := &inputCloser{in: input}
		var finishing sync.Once
		closer.onFinish = func() {
			finishing.Do(func() {
				// Finishing is no hang: the grace bounds it, not the guard.
				if guard != nil {
					guard.pause()
				}
				time.AfterFunc(time.Duration(finishGraceSeconds)*jobSecond, func() { stopWait(finishedError{}) })
			})
		}
		if isChat {
			turnIdle := newChatTurnIdle(time.Duration(defaultChatIdleSeconds)*jobSecond, input, guard, log)
			defer turnIdle.stop()
			input.setOnSend(turnIdle.turnStarted)
			closer.keepOpen = true
			closer.onTurnEnd = turnIdle.turnEnded
			closer.onTurnStart = turnIdle.turnStarted
		}
		cmd.Stdout = teeWriter{cmd.Stdout, closer}
	}
	if spec.Kind == jobKindCheck {
		// The check is the version first, then the one-line prompt.
		version, err := r.agentVersion(ctx, u, adapter)
		if err != nil {
			return nil, out, err
		}
		log.Step(adapter.Name + " " + version)
	}
	// The idle guard (#Q4718): an agent job that writes nothing for its idle
	// window is poked once, then killed. Bay's own lines do not count, only
	// the agent's streams. Not a JSON run's, which prints its one result at
	// its end and nothing before: its silence says nothing. An ACP agent's
	// JSON run is its stream (#Q4649), and is guarded like one.
	if guard != nil {
		guard.last.Store(time.Now().UnixNano())
		cmd.Stdout = guard.watch(cmd.Stdout)
		cmd.Stderr = guard.watch(cmd.Stderr)
		go guard.run(waitCtx, stopWait)
	}
	log.Step("agent " + adapter.Name + " started")
	code, err := r.wait(waitCtx, cmd, func() {
		switch {
		case acp != nil:
			acp.start(stdin)
		case stdin != nil:
			input.open(stdin, run.Prompt)
		}
	})
	var idle idleError
	var lingered bool
	switch cause := context.Cause(waitCtx); {
	case ctx.Err() != nil:
		// A cancel or the deadline: the caller reads its own cause.
	case errors.As(cause, &idle):
		err = idle
	case code == nil && errors.Is(cause, finishedError{}):
		// Stopped by the grace, not exited on its own as it ran out: its
		// last turn is its outcome (#Q4918), read below, not an error.
		lingered, err = true, nil
		log.Note(finishedError{}.Error())
	}
	if merger != nil {
		merger.end()
	}
	if stripper != nil {
		stripper.Flush()
	}
	log.endRedaction()
	if code != nil {
		log.Step(fmt.Sprintf("agent exited with status %d", *code))
	}
	if scanner != nil {
		if reply, isError, ok := scanner.Final(); ok && !isError {
			out.Result, out.HasResult = reply, true
		} else if ok && isError && strings.TrimSpace(reply) != "" {
			// An error result is no reply: its words go to the failure.
			out.ErrorResult = reply
		}
		// What the run cost, from the same final line, whether it ended
		// well or not: the tokens were spent either way (#Q4293).
		if totals, ok := scanner.Totals(); ok {
			out.Totals = &totals
		}
	}
	if lingered {
		// Stopped, not exited: the status is its last turn's.
		status := 0
		if !out.HasResult {
			status = 1
		}
		code = &status
	}
	if acp != nil {
		if why := acp.failure(); why != "" && out.ErrorResult == "" {
			out.ErrorResult = why
		}
		// An ACP agent ends its session and exits 0 whatever its last turn
		// said: a turn it could not run fails the job (#Q4647).
		if out.ErrorResult != "" && code != nil && *code == 0 {
			one := 1
			code = &one
			log.Note("the agent's last turn ended on an error")
		}
	}
	return code, out, err
}

// jobOutcome is what a run says beside its exit: the commit its source
// resolved, a warning (a write worktree kept with unpushed work), and the
// agent's final reply when its stream ended on one (#Q4288).
type jobOutcome struct {
	Commit      string
	Warning     string
	Result      string
	HasResult   bool
	ErrorResult string
	// Totals is the run's turns, tokens and cost (#Q4293), when its agent
	// CLI said them.
	Totals *connector.JobTotals
}

// wait starts cmd and waits for its exit, killing its process group when
// ctx ends: SIGTERM, then SIGKILL after the grace.
func (r *processRunner) wait(ctx context.Context, cmd *exec.Cmd, started ...func()) (*int, error) {
	if err := cmd.Start(); err != nil {
		return nil, fmt.Errorf("could not start %s: %w", filepath.Base(cmd.Path), err)
	}
	for _, fn := range started {
		fn()
	}
	done := make(chan error, 1)
	go func() { done <- cmd.Wait() }()
	select {
	case err := <-done:
		return exitCodeOf(cmd, err)
	case <-ctx.Done():
		killGroup(cmd.Process.Pid, false)
		select {
		case <-done:
		case <-time.After(r.killGrace):
			killGroup(cmd.Process.Pid, true)
			<-done
		}
		return nil, ctx.Err()
	}
}

func exitCodeOf(cmd *exec.Cmd, err error) (*int, error) {
	if cmd.ProcessState != nil {
		code := cmd.ProcessState.ExitCode()
		if code >= 0 {
			return &code, nil
		}
	}
	if err == nil {
		zero := 0
		return &zero, nil
	}
	return nil, err
}

// agentVersion asks an agent CLI for its version, as the jobs user.
func (r *processRunner) agentVersion(ctx context.Context, u *user.User, adapter agentAdapter) (string, error) {
	return r.toolVersion(ctx, u, adapter.Binary, adapter.VersionArgs, adapter.Env)
}

// toolVersion runs a tool's version command as the jobs user, and answers
// the first word of what it prints that holds a digit: `2.1.7 (Claude
// Code)`, `git version 2.43.0`, `gh version 2.40.1 (2024-01-01)`.
func (r *processRunner) toolVersion(ctx context.Context, u *user.User, binary string, args, env []string) (string, error) {
	out, err := r.toolOutput(ctx, u, binary, args, env)
	if err != nil {
		return "", err
	}
	if binary == "cf" && !cfIsCloudflares(out) {
		return "", errors.New("not Cloudflare's CLI: another program is installed as cf")
	}
	for _, field := range strings.Fields(out) {
		if strings.ContainsAny(field, "0123456789") {
			return cut(strings.TrimPrefix(field, "v"), 100), nil
		}
	}
	return "", fmt.Errorf("%s %s printed no version", binary, strings.Join(args, " "))
}

// toolOutput runs a tool as the jobs user and answers its stdout, or the
// error of a run that did not exit 0.
func (r *processRunner) toolOutput(ctx context.Context, u *user.User, binary string, args, env []string) (string, error) {
	stdout, _, code, err := r.toolRun(ctx, u, binary, args, env)
	if err != nil {
		return "", err
	}
	if code != 0 {
		return "", fmt.Errorf("%s %s exited with status %d", binary, strings.Join(args, " "), code)
	}
	return stdout, nil
}

// toolRun runs a tool as the jobs user, in its home, for at most 15 s, and
// answers what it printed on each stream and its exit status.
func (r *processRunner) toolRun(ctx context.Context, u *user.User, binary string, args, env []string) (stdout, stderr string, code int, err error) {
	var bin string
	if creds := jobCredentialsOf(ctx); binary == "gh" && creds != nil && creds.gh != "" {
		// A job that carries its GitHub token asks gh with it (#Q4361).
		bin = creds.gh
	} else if bin, err = r.lookPath(u.HomeDir, binary); err != nil {
		return "", "", 0, err
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd, err := r.command(ctx, u, u.HomeDir, bin, args, append(r.jobEnv(u), env...))
	if err != nil {
		return "", "", 0, err
	}
	var out, errOut strings.Builder
	cmd.Stdout, cmd.Stderr = &out, &errOut
	exit, err := r.wait(ctx, cmd)
	if err != nil {
		return "", "", 0, err
	}
	if exit != nil {
		code = *exit
	}
	return out.String(), errOut.String(), code, nil
}

/*
tools is what the jobs user has (#Q4220): each adapter's CLI, then git, gh,
cf and lore, each found or not on its PATH, with its version or the error of
its version command, and whether it is signed in (#Q4256, signins.go).
*/
func (r *processRunner) tools(ctx context.Context, u *user.User) []connector.InventoryTool {
	var out []connector.InventoryTool
	read := func(name, kind, binary string, args, env []string, messages bool) {
		tool := connector.InventoryTool{Name: name, Kind: kind, Messages: messages}
		if _, err := r.lookPath(u.HomeDir, binary); err != nil {
			tool.Error = cut(binary+" is not on the jobs user's PATH", 500)
			out = append(out, tool)
			return
		}
		tool.Found = true
		if v, err := r.toolVersion(ctx, u, binary, args, env); err != nil {
			tool.Error = cut(err.Error(), 500)
		} else {
			tool.Version = v
			// Its sign-in, quota, and live models from its own status command (#Q4256, #Q4877).
			probe := r.probeTool(ctx, u, name)
			tool.SignedIn = probe.SignedIn
			tool.Account = cut(probe.Account, 200)
			tool.Quota = probe.Quota
			tool.Models = probe.Models
		}
		out = append(out, tool)
	}
	for _, name := range adapterNames() {
		a := agentAdapters[name]
		read(a.Name, "agent", a.Binary, a.VersionArgs, a.Env, a.Messages)
	}
	for _, name := range jobTools {
		read(name, "tool", name, []string{"--version"}, nil, false)
	}
	return out
}

// ---------------------------------------------------------------------------
// The executor's side.
// ---------------------------------------------------------------------------

// jobs is the executor's state for one-shot jobs: the ones running now, and
// the tools the inventory reports.
type jobs struct {
	runner *processRunner

	mu      sync.Mutex
	running map[string]context.CancelCauseFunc
	// lanes is the lane each running job holds a slot of (#Q4525).
	lanes map[string]string
	// inputs is the stdin of each running job that takes messages (#Q4456).
	inputs map[string]*jobInput

	toolsMu sync.Mutex
	tools   []connector.InventoryTool
	toolsAt time.Time
	// toolsPath is the jobs PATH the tools were read with: a new one
	// (`bay config jobs --path`) reads them again at once.
	toolsPath string
}

// jobSecond is what a spec's timeoutSeconds counts in: a second, and a
// millisecond in the tests, which cannot wait out a real deadline.
var jobSecond = time.Second

// errJobCancelled is the cause a `job-cancel` stops a job with.
var errJobCancelled = errors.New("cancelled by a job-cancel")

func newJobs(root string) *jobs {
	return &jobs{runner: newProcessRunner(root),
		running: map[string]context.CancelCauseFunc{}, lanes: map[string]string{}, inputs: map[string]*jobInput{}}
}

// run executes a job as the jobs user.
func (j *jobs) run(ctx context.Context, id string, spec jobSpec, log *jobLog) (*int, jobOutcome, error) {
	input := &jobInput{}
	j.mu.Lock()
	j.inputs[id] = input
	j.mu.Unlock()
	defer func() {
		j.mu.Lock()
		delete(j.inputs, id)
		j.mu.Unlock()
	}()
	return j.runner.run(ctx, id, spec, log, input)
}

// message writes a member's message to a running job's stdin (#Q4456).
func (j *jobs) message(id, text string) (bool, error) {
	if j == nil {
		return false, nil
	}
	j.mu.Lock()
	input, ok := j.inputs[id]
	j.mu.Unlock()
	if !ok {
		return false, nil
	}
	return true, input.send(text)
}

/*
The two lanes a job runs in (#Q4525), each with its own limit. A job that
changes code runs the project's checks, and the machine's cores bound how
many of those it takes. Any other job, one that reads the code or takes
none, or a capability check, is an agent CLI waiting on its model: it never
waits behind a job that changes code.
*/
const (
	jobLaneWrite = "write"
	jobLaneRead  = "read"
	jobLaneChat  = "chat"
)

// lane is the lane a spec's job runs in: the one Lore names (#Q4586), so a
// job that changes code with no repository behind it (source none) is still
// a write job, as Lore counted it; else a write source's.
func (s jobSpec) lane() string {
	if s.Kind == "agent" && s.Lane != "" {
		return s.Lane
	}
	if s.Kind == "agent" && s.Source != nil && s.Source.Mode == "write" {
		return jobLaneWrite
	}
	return jobLaneRead
}

// laneLimit is how many jobs of a lane this machine runs at once, and the
// flag that says so.
func (c jobsConfig) laneLimit(lane string) (int, string) {
	switch lane {
	case jobLaneWrite:
		return c.jobsLimit(), "--max-jobs"
	case jobLaneChat:
		return c.chatJobsLimit(), "--max-chat-jobs"
	default:
		return c.readJobsLimit(), "--max-read-jobs"
	}
}

// claim takes one of a lane's job slots, of which there are `limit`.
func (j *jobs) claim(id string, cancel context.CancelCauseFunc, lane string, limit int) bool {
	j.mu.Lock()
	defer j.mu.Unlock()
	held := 0
	for _, l := range j.lanes {
		if l == lane {
			held++
		}
	}
	if held >= limit {
		return false
	}
	j.running[id] = cancel
	j.lanes[id] = lane
	return true
}

func (j *jobs) release(id string) {
	j.mu.Lock()
	defer j.mu.Unlock()
	delete(j.running, id)
	delete(j.lanes, id)
}

// laneIDs is the jobs running in a lane, sorted, joined by commas.
func (j *jobs) laneIDs(lane string) string {
	j.mu.Lock()
	defer j.mu.Unlock()
	var ids []string
	for id, l := range j.lanes {
		if l == lane {
			ids = append(ids, id)
		}
	}
	sort.Strings(ids)
	return strings.Join(ids, ",")
}

// runningIDs is the jobs running now, sorted, joined by commas: what the
// inventory's `running` says.
func (j *jobs) runningIDs() string {
	if j == nil {
		return ""
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	ids := make([]string, 0, len(j.running))
	for id := range j.running {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	return strings.Join(ids, ",")
}

func (j *jobs) stop(id string) bool {
	if j == nil {
		return false
	}
	j.mu.Lock()
	defer j.mu.Unlock()
	cancel, ok := j.running[id]
	if !ok {
		return false
	}
	cancel(errJobCancelled)
	return true
}

// inventory is the jobs block of the inventory: nil on a root Bay without a
// jobs user; a Bay running as a user reports its own (#Q4640).
// Nil-safe, like every read of the slot: an executor built without
// newActions (a CLI path, a test) has no job runner and reports none.
func (j *jobs) inventory(ctx context.Context) *connector.InventoryJobs {
	if j == nil {
		return nil
	}
	cfg, err := loadJobsConfig(j.runner.root)
	if err != nil || (j.runner.switchUser && cfg.User == "") {
		return nil
	}
	who := cfg.User
	if !j.runner.switchUser {
		// Jobs run as Bay's own user (#Q4640).
		if me, err := user.Current(); err == nil {
			who = me.Username
		}
	}
	// Sources says this bay prepares a job's source (#Q4245): Lore sends a
	// read or write job to no bay that does not say so.
	out := &connector.InventoryJobs{User: who, AsSelf: !j.runner.switchUser, Running: j.runningIDs(), Sources: true, Result: true, GitHubTokens: true, Lanes: true, AgentAccounts: true, GitRemotes: true, IdleGuard: true,
		MaxJobs: cfg.jobsLimit(), MaxReadJobs: cfg.readJobsLimit(), MaxChatJobs: cfg.chatJobsLimit()}
	// What the jobs user has, read again when older than ten minutes: a
	// version command per tool is cheap, but not on every inventory.
	j.toolsMu.Lock()
	defer j.toolsMu.Unlock()
	if time.Since(j.toolsAt) > 10*time.Minute || cfg.Path != j.toolsPath {
		j.toolsPath = cfg.Path
		j.tools = nil
		if u, err := j.runner.jobsUser(); err == nil {
			j.tools = j.runner.tools(ctx, u)
		}
		j.toolsAt = time.Now()
	}
	out.Tools = j.tools
	return out
}

/*
jobRun pulls the spec, runs the job and streams its log, outside the machine
mutex. The terminal status is `done` (exit 0), `failed` (a refusal or another
exit), `timed_out` or `cancelled`.
*/
func (a *actions) jobRun(ctx context.Context, cmd connector.Command) (status, step, reason string, extra connector.Extra) {
	if !a.latestWelcome().JobsAllowed {
		return "failed", "", "this host does not run jobs: its home project has not allowed them, and the welcome frame said so", extra
	}
	if a.jobs == nil {
		return "failed", "", "this bay process has no job runner", extra
	}
	cfg, ok, err := connector.NewStore(a.s.root).Load()
	if err != nil || !ok {
		return "failed", "", "no connector is configured on this bay, so there is nothing to pull from", extra
	}
	jobsCfg, err := loadJobsConfig(a.s.root)
	if err != nil {
		return "failed", "", "the jobs config is unreadable: " + err.Error(), extra
	}
	// The spec first (#Q4525): it says which lane the job runs in.
	client := &http.Client{Timeout: connector.FetchTimeout}
	raw, err := connector.PullJobSpec(ctx, client, cfg, cmd.ID)
	if err != nil {
		return "failed", "pulling", "could not pull the job spec: " + err.Error(), extra
	}
	spec, err := parseJobSpec(raw, cfg.Sink)
	if err != nil {
		return "failed", "validating", err.Error(), extra
	}
	jobCtx, cancel := context.WithCancelCause(context.WithoutCancel(ctx))
	defer cancel(nil)
	lane := spec.lane()
	if limit, flag := jobsCfg.laneLimit(lane); !a.jobs.claim(cmd.ID, cancel, lane, limit) {
		// Busy, not refused (#Q4249): Lore queues it again when a job of
		// this host ends.
		what := "that change no code"
		switch lane {
		case jobLaneWrite:
			what = "changing code"
		case jobLaneChat:
			what = "for chat"
		}
		return "failed", stepBusy, fmt.Sprintf("this bay already runs %d job(s) %s (%s), its limit: bay config jobs %s raises it", limit, what, a.jobs.laneIDs(lane), flag), extra
	}
	defer a.jobs.release(cmd.ID)
	if a.kick != nil {
		// The inventory says which job runs.
		a.kick()
	}

	// A spool left by an earlier run of this id (a Bay that died mid-job)
	// is not this run's log.
	_ = os.RemoveAll(jobLogDir(a.s.root, cmd.ID))
	log, err := openJobLog(a.s.root, cmd.ID)
	if err != nil {
		return "failed", "", "could not open the job's log spool: " + err.Error(), extra
	}
	// The agent account never reaches the log (#Q4639), nor the ack below.
	secret := spec.AgentAccount.secret()
	log.redact(secret)

	runCtx, stopDeadline := context.WithTimeoutCause(jobCtx, time.Duration(spec.TimeoutSeconds)*jobSecond, context.DeadlineExceeded)
	defer stopDeadline()
	streamed := make(chan struct{})
	// The streamer takes its context as an argument: runCtx is reassigned
	// just below, and a closure reading it raced that write (#Q4719).
	go func(ctx context.Context) {
		defer close(streamed)
		a.streamJobLog(ctx, log)
	}(runCtx)

	// Asked when the job's GitHub token nears its end (#Q4361).
	runCtx = withTokenRenewer(runCtx, func(ctx context.Context) (jobGitHub, error) {
		raw, err := connector.RenewJobToken(ctx, client, cfg, cmd.ID)
		if err != nil {
			return jobGitHub{}, err
		}
		var gh jobGitHub
		if err := json.Unmarshal(raw, &gh); err != nil {
			return jobGitHub{}, fmt.Errorf("the renewed token is not JSON")
		}
		return gh, nil
	})
	exit, outcome, runErr := a.jobs.run(runCtx, cmd.ID, spec, log)
	outcome.Result = redactString(outcome.Result, secret)
	outcome.ErrorResult = redactString(outcome.ErrorResult, secret)
	outcome.Warning = redactString(outcome.Warning, secret)
	extra = connector.Extra{Job: true, ExitCode: exit, Warning: outcome.Warning, Commit: outcome.Commit, Totals: outcome.Totals}
	if outcome.HasResult {
		extra.Result, extra.ResultTruncated = connector.CutResult(outcome.Result)
		extra.HasResult = true
	}
	cause := context.Cause(runCtx)
	switch {
	case errors.Is(cause, errJobCancelled):
		status, reason = connector.AckCancelled, "cancelled by a job-cancel; the process group was killed"
	case errors.Is(cause, context.DeadlineExceeded):
		status, reason = connector.AckTimedOut, fmt.Sprintf("the job ran past its %d s timeout; the process group was killed", spec.TimeoutSeconds)
	case errors.As(runErr, new(idleError)):
		// Silent past its idle window and its poke (#Q4718): timed out too.
		status, reason = connector.AckTimedOut, runErr.Error()
	case runErr != nil:
		status, reason = "failed", runErr.Error()
		var busy busyError
		if errors.As(runErr, &busy) {
			step = stepBusy
		}
	case exit != nil && *exit == 0:
		status = "done"
	default:
		status = "failed"
		reason = fmt.Sprintf("the agent exited with status %d", *exit)
		if outcome.ErrorResult != "" {
			reason += ": " + cut(strings.TrimSpace(outcome.ErrorResult), 400)
		} else if tail := strings.TrimSpace(log.stderrTail(400)); tail != "" {
			reason += ": " + tail
		}
	}
	reason = redactString(reason, secret)
	if status != "done" && exit == nil {
		// Said in the log too, where somebody reading it looks first.
		log.Note(reason)
	}
	stopDeadline()
	<-streamed
	a.drainJobLog(ctx, log, 5*time.Second)
	return status, step, reason, extra
}

// streamJobLog flushes the spool every jobFlushEvery until ctx ends.
func (a *actions) streamJobLog(ctx context.Context, log *jobLog) {
	ticker := time.NewTicker(jobFlushEvery)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
			if a.sendFrame != nil {
				log.flush(a.sendFrame, a.connGeneration(), false)
			}
		}
	}
}

/*
drainJobLog sends what is left of a finished job's log, for up to `wait`, and
removes the spool once all of it went out. A spool that could not drain (the
socket is down) stays on disk: the job-run's redelivery replays it before it
re-acks, since Lore redelivers a command whose terminal ack it never got.
*/
func (a *actions) drainJobLog(ctx context.Context, log *jobLog, wait time.Duration) {
	if a.sendFrame == nil {
		log.remove()
		return
	}
	deadline := time.Now().Add(wait)
	for {
		if !log.flush(a.sendFrame, a.connGeneration(), true) {
			log.remove()
			return
		}
		if time.Now().After(deadline) || ctx.Err() != nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
}

// replayJobLog drains a spool a redelivered job-run left behind, if any.
func (a *actions) replayJobLog(ctx context.Context, id string) {
	if _, err := os.Stat(jobLogDir(a.s.root, id)); err != nil {
		return
	}
	log, err := openJobLog(a.s.root, id)
	if err != nil {
		return
	}
	a.drainJobLog(ctx, log, 10*time.Second)
}

func (a *actions) connGeneration() uint64 {
	if a.generation == nil {
		return 0
	}
	return a.generation()
}

// jobCancel stops the job a `job-cancel` names. Its own ack is `done` once
// the kill is sent; the job's `job-run` acks `cancelled` when it has ended.
//
// A job this bay does not run is ended in Lore all the same (#Q4915): one
// that ended here gets its stored ack said again, and one this bay never ran
// or forgot (it restarted) is recorded as cancelled and acked so, which also
// keeps a late delivery of its `job-run` from starting it.
func (a *actions) jobCancel(cmd connector.Command, send func(connector.Ack) error) (status, step, reason string) {
	if cmd.JobCommandID == "" {
		return "failed", "", "a job-cancel names the job-run it stops"
	}
	if a.jobs.stop(cmd.JobCommandID) {
		return "done", "", "the job's process group is being killed"
	}
	if a.outcomes.Running(cmd.JobCommandID) {
		// Picked up and not yet claimed a slot: it ends on its own ack.
		return "done", "", "the job is starting; it acks when it ends"
	}
	if prior, ok := a.outcomes.Get(cmd.JobCommandID); ok {
		ack := outcomeAck(prior)
		ack.ID = cmd.JobCommandID
		_ = send(ack)
		return "done", "", "the job had already ended (" + prior.Status + ")"
	}
	const why = "cancelled while this bay ran no such job: it restarted since the job started, or never started it"
	out, err := a.outcomes.Finish(cmd.JobCommandID, connector.AckCancelled, "", why, connector.Extra{Job: true}, time.Now())
	if err != nil {
		a.s.log.Warn("could not persist a cancelled job's outcome", "command", cmd.JobCommandID, "err", err)
	}
	ack := outcomeAck(out)
	ack.ID = cmd.JobCommandID
	_ = send(ack)
	return "done", "", "no such job runs on this bay; it is reported cancelled"
}

// maxJobMessage is the longest message a `job-message` writes.
const maxJobMessage = 32 << 10

// jobMessage writes a `job-message` to the running job it names (#Q4456).
// Refused for a job this bay does not run and for one whose agent reads no
// message while it runs.
func (a *actions) jobMessage(cmd connector.Command) (status, step, reason string) {
	if cmd.JobCommandID == "" {
		return "failed", "", "a job-message names the job-run it writes to"
	}
	if strings.TrimSpace(cmd.Message) == "" {
		return "failed", "", "a job-message carries a message"
	}
	if len(cmd.Message) > maxJobMessage {
		return "failed", "", fmt.Sprintf("a job-message is at most %d bytes", maxJobMessage)
	}
	found, err := a.jobs.message(cmd.JobCommandID, cmd.Message)
	if !found {
		return "failed", "", "no such job runs on this bay"
	}
	if err != nil {
		return "failed", "", err.Error()
	}
	return "done", "", "the message was written to the job's input"
}

// cut truncates to n runes.
func cut(s string, n int) string {
	runes := []rune(s)
	if len(runes) <= n {
		return s
	}
	return string(runes[:n-1]) + "…"
}
