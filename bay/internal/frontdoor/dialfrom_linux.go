//go:build linux

package frontdoor

import (
	"fmt"
	"net"
	"os"
	"runtime"
	"strconv"
	"time"

	"golang.org/x/sys/unix"
)

/*
DialFrom opens a TCP connection to addr from inside the network namespace of
process pid, a replica's, and closes it (#Q4908): the path a replica's
request takes, through the bridge and every base chain of the host's input
hook, the host firewall's included. Reading the table's rules proves none of
that, since an accept in one table is not final.

The goroutine locks its thread and enters the namespace; it never unlocks, so
the thread, left in the replica's namespace, ends with the goroutine and no
other goroutine ever runs on it. The socket is created on that thread, so it
belongs to the replica's namespace. Needs root (CAP_SYS_ADMIN).
*/
func DialFrom(pid int, addr string, timeout time.Duration) error {
	errc := make(chan error, 1)
	go func() {
		runtime.LockOSThread()
		ns, err := os.Open("/proc/" + strconv.Itoa(pid) + "/ns/net")
		if err != nil {
			errc <- fmt.Errorf("%w: %w", ErrNamespace, err)
			return
		}
		defer ns.Close()
		if err := unix.Setns(int(ns.Fd()), unix.CLONE_NEWNET); err != nil {
			errc <- fmt.Errorf("%w: %w", ErrNamespace, err)
			return
		}
		conn, err := net.DialTimeout("tcp", addr, timeout)
		if err != nil {
			errc <- err
			return
		}
		conn.Close()
		errc <- nil
	}()
	return <-errc
}
