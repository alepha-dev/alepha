//go:build darwin

package connector

import (
	"context"
	"testing"
)

// The real Mac this runs on (#Q4641): every figure the Linux gauge reports,
// within its bounds.
func TestMacGaugeReadsThisMac(t *testing.T) {
	g := HostGauge(t.TempDir())
	r, ok := g.Sample(context.Background())
	if !ok {
		t.Fatal("no reading")
	}
	if r.CPUPercent < 0 || r.CPUPercent > 100 || r.MemoryPercent <= 0 || r.MemoryPercent > 100 {
		t.Fatalf("reading = %+v", r)
	}
	h := r.Host
	if h.Cores == nil || *h.Cores < 1 || h.MemTotalBytes == nil || h.DiskTotalBytes == nil || h.Load1 == nil || h.UptimeSeconds == nil {
		t.Fatalf("host = %+v", h)
	}
}
