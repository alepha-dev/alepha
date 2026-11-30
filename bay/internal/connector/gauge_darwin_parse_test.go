package connector

import "testing"

func TestParseTopCPU(t *testing.T) {
	out := "Processes: 600 total\nCPU usage: 10.55% user, 9.13% sys, 80.31% idle \n\nCPU usage: 4.91% user, 2.58% sys, 92.50% idle \n"
	if cpu, ok := parseTopCPU(out); !ok || cpu < 7.49 || cpu > 7.51 {
		t.Fatalf("cpu = %v, %v: the second sample, 100 - 92.50", cpu, ok)
	}
	if _, ok := parseTopCPU("nothing here"); ok {
		t.Fatal("a top with no CPU line read as a figure")
	}
}

func TestParseVMStat(t *testing.T) {
	out := `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                   447208.
Pages active:                                 1000.
Pages inactive:                               923836.
Pages wired down:                             200.
Pages occupied by compressor:                 50.
"Translation faults":                      342289505.
`
	used, ok := parseVMStat(out)
	if !ok || used != (1000+200+50)*16384 {
		t.Fatalf("used = %d, %v", used, ok)
	}
	if _, ok := parseVMStat("Pages active: 1."); ok {
		t.Fatal("a vm_stat with no page size read as a figure")
	}
}
