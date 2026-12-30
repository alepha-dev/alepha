# A Mac as an agent host

A Mac runs Bay as the logged-in user: it reports the machine to Lore and runs
Lore's agent jobs as that user, with the tools that user installed, Xcode and
the iOS simulator included. On macOS Bay runs the `metrics` and `runners`
modules only: apps and stacks stay on Linux, and `bay set apps true` is refused.

The usual machine is a Mac mini that never sleeps and logs in on its own.

## What a job needs on the Mac

Install these by hand, as the user Bay runs as:

- **git**, from the Xcode command line tools (`xcode-select --install`) or
  Homebrew.
- At least one agent CLI: **Claude Code** (`claude`), **GitHub Copilot CLI**
  (`copilot`), **Antigravity** (`agy`) or **OpenAI Codex** (`codex-acp`, from
  `npm install -g @agentclientprotocol/codex-acp`). Jobs can sign in with a project agent
  account from Lore; signing the CLI in on the Mac (`claude auth login`,
  `agy acp --login`, `codex-acp cli login`) also offers the host's own sign-in. Claude Code and
  Antigravity keep their credentials in the login keychain, which the
  LaunchAgent can read because it runs in your session.
- **Xcode**, from the App Store, for jobs that build an iOS app or boot the
  simulator. Open it once to accept its license.
- What your projects use: Node, Bun, Docker Desktop, `gh`, `playwright-cli`.

If a credential in your `~/.claude/settings.json` (an `env` block or an
`apiKeyHelper`) would win over a job's agent account, the job fails at its
start rather than use it: remove it.

For a repository that is neither connected through GitHub or GitLab nor hosted
in Lore, the job uses your own git credentials: an SSH key that works without
an agent (a key with no passphrase, or `UseKeychain yes` and `IdentityFile` in
`~/.ssh/config`), or a credential helper in `~/.gitconfig`.

## Install

Run the installer as yourself, never with `sudo`, with the token Lore gives
when you add the machine:

```bash
curl -sSL https://alepha.dev/bay/install.sh \
  | LORE_URL=https://lore.example.com LORE_TOKEN=mch_enr_... sh
```

It installs Bun and Bay under `~/.local/share/bay`, the launcher at
`~/.local/bin/bay`, writes a **LaunchAgent**
(`~/Library/LaunchAgents/dev.alepha.bay.plist`) and starts it. The
configuration is `~/.config/bay/config.json`; the log is
`~/.local/share/bay/bay.log`. See [Bay as a user](/bay/docs/guides-installation#bay-as-a-user)
for every path.

A LaunchAgent and not a LaunchDaemon: a LaunchAgent runs in your logged-in
session, which is what the iOS simulator, the keychain and anything with a
window need. launchd starts it at login and again whenever it stops.

Then record the jobs' PATH and turn jobs on:

```bash
bay runners setup
bay set runners true
```

In Lore, the machine's page shows the Mac's load, memory and disk, and the
agent CLIs it found.

## The jobs' PATH

A LaunchAgent starts with a minimal PATH, which has no Homebrew, nvm,
`~/.bun/bin` or Xcode tools. Jobs use `runners:path` instead, which
`bay runners setup` records from the shell it runs in, followed by the agent
CLIs' own install folders. After you install a tool somewhere new (a Node
version through nvm, a Homebrew prefix), run it again from a shell that finds
the tool:

```bash
bay runners setup
```

It prints every tool it finds or misses, with its version and sign-in state,
and the command to sign in one only the host can sign in (Antigravity, Codex, `cf`):
Claude Code, Copilot CLI and `gh` get their credentials from Lore with each
job. `bay doctor` repeats the check (`runners.tools`).

## Keep it running

A job only runs while the Mac is awake and logged in:

- **Automatic login**: System Settings > Users & Groups > Automatically log in
  as. FileVault prevents automatic login: turn FileVault off on this machine,
  or log in by hand after each restart.
- **No sleep**: `sudo pmset -a sleep 0`, and in System Settings > Energy, start
  up automatically after a power failure.
- **Upgrades** install themselves while no job runs, unless `upgrade:auto` is
  `false`; Lore and `bay upgrade <x.y.z>` start one too. On macOS the new
  version is installed beside the old one, the symlinks move, and launchd
  restarts the LaunchAgent. If the new version does not serve within 60
  seconds, Bay goes back to the one that ran. See [Upgrading Bay](/bay/docs/guides-installation#upgrading-bay).

## Remove it

```bash
launchctl bootout "gui/$(id -u)/dev.alepha.bay"
rm ~/Library/LaunchAgents/dev.alepha.bay.plist
rm -rf ~/.local/share/bay ~/.local/bin/bay ~/.config/bay
```

Then delete the machine in Lore.
