//go:build darwin

package connector

import (
	"context"
	"encoding/binary"
	"os/exec"
	"sync"
	"time"

	"golang.org/x/sys/unix"
)

/*
macGauge reads a Mac without cgo (#Q4641): the core count, the memory size,
the load and the boot time from sysctl, the disk from statfs, the memory in
use from `vm_stat`, and the CPU from `top`, whose second sample covers its
one-second interval (Mach's host_statistics needs cgo).
*/
type macGauge struct {
	mu   sync.Mutex
	root string
	// run is a seam over the two commands.
	run func(ctx context.Context, name string, args ...string) (string, error)
}

// HostGauge reads the Mac, and the filesystem holding the Bay root.
func HostGauge(root string) Gauge {
	return &macGauge{root: root, run: func(ctx context.Context, name string, args ...string) (string, error) {
		out, err := exec.CommandContext(ctx, name, args...).Output()
		return string(out), err
	}}
}

func (g *macGauge) Sample(ctx context.Context) (Reading, bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := g.run(ctx, "/usr/bin/top", "-l", "2", "-n", "0", "-s", "1")
	if err != nil {
		return Reading{}, false
	}
	cpu, ok := parseTopCPU(out)
	if !ok {
		return Reading{}, false
	}
	host, _ := g.host(ctx)
	if host.MemTotalBytes == nil || host.MemUsedBytes == nil || *host.MemTotalBytes == 0 {
		return Reading{}, false
	}
	mem := float64(*host.MemUsedBytes) / float64(*host.MemTotalBytes) * 100
	return Reading{CPUPercent: cpu, MemoryPercent: mem, Host: host}, true
}

func (g *macGauge) Host(ctx context.Context) (Host, bool) {
	return g.host(ctx)
}

// host reads each fact independently, as the Linux gauge does: one that
// cannot be read drops that field only.
func (g *macGauge) host(ctx context.Context) (Host, bool) {
	var h Host
	if n, err := unix.SysctlUint32("hw.ncpu"); err == nil {
		cores := int(n)
		h.Cores = &cores
	}
	if total, err := unix.SysctlUint64("hw.memsize"); err == nil {
		h.MemTotalBytes = &total
		if out, err := g.run(ctx, "/usr/bin/vm_stat"); err == nil {
			if used, ok := parseVMStat(out); ok {
				if used > total {
					used = total
				}
				h.MemUsedBytes = &used
			}
		}
	}
	var fs unix.Statfs_t
	if err := unix.Statfs(g.root, &fs); err == nil && fs.Blocks > 0 {
		total := fs.Blocks * uint64(fs.Bsize)
		used := (fs.Blocks - fs.Bfree) * uint64(fs.Bsize)
		h.DiskTotalBytes, h.DiskUsedBytes = &total, &used
	}
	// struct loadavg { fixpt_t ldavg[3]; long fscale; }: three uint32, four
	// bytes of padding, an int64.
	if raw, err := unix.SysctlRaw("vm.loadavg"); err == nil && len(raw) >= 24 {
		scale := binary.LittleEndian.Uint64(raw[16:24])
		if scale > 0 {
			load := float64(binary.LittleEndian.Uint32(raw[0:4])) / float64(scale)
			h.Load1 = &load
		}
	}
	if boot, err := unix.SysctlTimeval("kern.boottime"); err == nil {
		if up := time.Since(time.Unix(boot.Unix())); up > 0 {
			seconds := uint64(up.Seconds())
			h.UptimeSeconds = &seconds
		}
	}
	return h, !h.Empty()
}
