package main

import (
	"encoding/json"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

/*
The jobs user's Copilot CLI configuration (#Q4647), read as #Q4645 found it.

Copilot keeps its files in `~/.copilot` (`COPILOT_HOME`, which never reaches a
job: jobEnv starts from nothing). Three of them matter to a job:

  - `providers.json`, the models a user brought (BYOK), and `settings.json`'s
    `modelProviderId`: a provider set there would run the job on the host's
    model and key instead of the account's Copilot. The job fails at start
    and says which file to change, as the host's Claude settings do
    (claudesettings.go). The model itself (`settings.json`'s `model`) stays
    the host owner's default.
  - `mcp-config.json`, the user's MCP servers. No Copilot flag keeps them
    out of a run (there is no `--strict-mcp-config`), and the host is
    trusted: they load beside Lore's, and Bay names them, in `bay doctor` and
    at the start of the job's log.
  - `config.json` lists `loggedInUsers` once `copilot login` ran. It is not
    read: the account's COPILOT_GITHUB_TOKEN comes before a stored login in
    Copilot's order, so a host login neither helps nor harms a job, as with
    Claude since #Q4639.

`config.json` and `settings.json` may carry `//` comment lines, which Copilot
writes itself; they are dropped before parsing.
*/

// copilotConfigMax is the largest Copilot config file Bay reads.
const copilotConfigMax = 1 << 20

// copilotHomeOf is a user's Copilot directory.
func copilotHomeOf(home string) string { return filepath.Join(home, ".copilot") }

// readCopilotJSON reads one of Copilot's files, its `//` comment lines
// dropped. Absent answers nil and no error.
func readCopilotJSON(path string) (any, error) {
	// The jobs user's own files, read by Bay (root on a server): a regular
	// file only, never a link it planted, and at most 1 MiB of it.
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fmt.Errorf("not a regular file")
	}
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, copilotConfigMax+1))
	if err != nil {
		return nil, err
	}
	if len(raw) > copilotConfigMax {
		return nil, fmt.Errorf("larger than %d bytes", copilotConfigMax)
	}
	var kept []string
	for _, line := range strings.Split(string(raw), "\n") {
		if !strings.HasPrefix(strings.TrimSpace(line), "//") {
			kept = append(kept, line)
		}
	}
	body := strings.TrimSpace(strings.Join(kept, "\n"))
	if body == "" {
		return nil, nil
	}
	var v any
	if err := json.Unmarshal([]byte(body), &v); err != nil {
		return nil, err
	}
	return v, nil
}

/*
copilotProviderOverride answers why the jobs user's Copilot config would run a
job on another model provider than Copilot's, or "" when it does not. A file
that does not parse fails the job too, since what it holds cannot be checked.
*/
func copilotProviderOverride(dir string) string {
	providers := filepath.Join(dir, "providers.json")
	v, err := readCopilotJSON(providers)
	if err != nil {
		return fmt.Sprintf("%s does not parse (%v): fix it, so no model provider in it can run Copilot instead of the job's agent account", providers, err)
	}
	if n := providerCount(v); n > 0 {
		return fmt.Sprintf("%s declares %d model provider(s), which Copilot could use instead of the job's agent account: remove them (copilot /model) or the file", providers, n)
	}
	settings := filepath.Join(dir, "settings.json")
	v, err = readCopilotJSON(settings)
	if err != nil {
		return fmt.Sprintf("%s does not parse (%v): fix it, so no model provider in it can run Copilot instead of the job's agent account", settings, err)
	}
	if m, ok := v.(map[string]any); ok {
		if id, _ := m["modelProviderId"].(string); id != "" && id != "copilot" {
			return fmt.Sprintf("%s sets modelProviderId %q, a provider Copilot would use instead of the job's agent account: remove it from that file", settings, id)
		}
	}
	return ""
}

// providerCount is how many providers a providers.json holds: its
// `providers` entry, or the file itself when it is a list or a map.
func providerCount(v any) int {
	if m, ok := v.(map[string]any); ok {
		if inner, ok := m["providers"]; ok {
			return providerCount(inner)
		}
		return len(m)
	}
	if list, ok := v.([]any); ok {
		return len(list)
	}
	return 0
}

// copilotHostMCPServers is the names of the servers the jobs user's
// `mcp-config.json` declares, sorted; none when it is absent or unreadable.
func copilotHostMCPServers(dir string) []string {
	v, err := readCopilotJSON(filepath.Join(dir, "mcp-config.json"))
	if err != nil {
		return nil
	}
	m, _ := v.(map[string]any)
	servers, _ := m["mcpServers"].(map[string]any)
	names := make([]string, 0, len(servers))
	for name := range servers {
		names = append(names, name)
	}
	sort.Strings(names)
	return names
}
