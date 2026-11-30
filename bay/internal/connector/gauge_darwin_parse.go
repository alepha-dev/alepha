package connector

import (
	"regexp"
	"strconv"
	"strings"
)

/*
The readings a Mac gives as text (#Q4641), parsed apart from the darwin gauge
so the parsers are tested on every platform: Bay is developed on macOS and
checked on Linux.
*/

var (
	topCPUPattern   = regexp.MustCompile(`CPU usage:\s*[0-9.]+% user,\s*[0-9.]+% sys,\s*([0-9.]+)% idle`)
	vmPageSize      = regexp.MustCompile(`page size of (\d+) bytes`)
	vmStatLine      = regexp.MustCompile(`^"?([^":]+)"?:\s+(\d+)\.?$`)
	vmStatUsedPages = []string{"Pages active", "Pages wired down", "Pages occupied by compressor"}
)

// parseTopCPU answers the busy share of the LAST sample `top -l 2 -n 0`
// printed: the first one covers the time since boot, the second the interval.
func parseTopCPU(out string) (float64, bool) {
	all := topCPUPattern.FindAllStringSubmatch(out, -1)
	if len(all) == 0 {
		return 0, false
	}
	idle, err := strconv.ParseFloat(all[len(all)-1][1], 64)
	if err != nil || idle < 0 || idle > 100 {
		return 0, false
	}
	return 100 - idle, true
}

// parseVMStat answers the bytes in use as Activity Monitor counts them: the
// active, wired and compressed pages, times the page size.
func parseVMStat(out string) (uint64, bool) {
	m := vmPageSize.FindStringSubmatch(out)
	if m == nil {
		return 0, false
	}
	size, err := strconv.ParseUint(m[1], 10, 64)
	if err != nil || size == 0 {
		return 0, false
	}
	pages := map[string]uint64{}
	for _, line := range strings.Split(out, "\n") {
		if f := vmStatLine.FindStringSubmatch(strings.TrimSpace(line)); f != nil {
			n, _ := strconv.ParseUint(f[2], 10, 64)
			pages[f[1]] = n
		}
	}
	var used uint64
	found := false
	for _, name := range vmStatUsedPages {
		if n, ok := pages[name]; ok {
			used += n
			found = true
		}
	}
	return used * size, found
}
