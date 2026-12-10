//go:build linux

package frontdoor

import (
	"errors"
	"net"
	"os"
	"testing"
	"time"
)

// DialFrom into this process's own namespace: as root it reaches a local
// listener; as a user it cannot enter a namespace, and says so with
// ErrNamespace rather than as a failed dial.
func TestDialFromEntersTheNamespaceOrSaysItCannot(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	err = DialFrom(os.Getpid(), ln.Addr().String(), time.Second)
	if os.Geteuid() == 0 {
		// Root in a container without CAP_SYS_ADMIN (./test-linux.sh) cannot
		// enter a namespace either.
		if errors.Is(err, ErrNamespace) {
			t.Skipf("root, but no CAP_SYS_ADMIN: %v", err)
		}
		if err != nil {
			t.Fatalf("as root: %v", err)
		}
		return
	}
	if !errors.Is(err, ErrNamespace) {
		t.Fatalf("as a user: %v", err)
	}
}

func TestDialFromAMissingProcessTestsNothing(t *testing.T) {
	if err := DialFrom(1<<30, "127.0.0.1:1", time.Second); !errors.Is(err, ErrNamespace) {
		t.Fatalf("err = %v", err)
	}
}
