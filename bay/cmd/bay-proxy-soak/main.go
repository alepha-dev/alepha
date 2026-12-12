//go:build linux

/**
 * Go Bay proxy control-group binary for #Q4985 soak testing.
 *
 * Mounts the real `bay/internal/proxy.Proxy` + `bay/internal/state.Store` on a
 * SO_REUSEPORT listener with the exact same CLI contract as `soak-proxy/proxy.ts`:
 *   - Host routing: app.example.test (blue/green), slow.example.test, kill.example.test
 *   - SIGUSR1: atomic blue/green swap via store.SetHostPort
 *   - SIGTERM/SIGINT: handedServer-style graceful drain (stop accepting, wait for
 *     in-flight HTTP requests, then Shutdown)
 *
 * Build from `bay/`:
 *   go build -o /tmp/bay-go-proxy ./cmd/bay-proxy-soak
 */
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/alepha-dev/bay/internal/proxy"
	"github.com/alepha-dev/bay/internal/state"
	"golang.org/x/sys/unix"
)

func parsePort(rawURL string) (int, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return 0, err
	}
	_, portStr, err := net.SplitHostPort(u.Host)
	if err != nil {
		return 0, err
	}
	return strconv.Atoi(portStr)
}

type connTracker struct {
	mu   sync.Mutex
	busy map[net.Conn]struct{}
	ws   atomic.Int64
}

func newConnTracker() *connTracker {
	return &connTracker{busy: map[net.Conn]struct{}{}}
}

func (t *connTracker) onState(c net.Conn, s http.ConnState) {
	t.mu.Lock()
	switch s {
	case http.StateNew, http.StateActive:
		t.busy[c] = struct{}{}
	case http.StateHijacked:
		delete(t.busy, c)
		t.ws.Add(1)
	default:
		delete(t.busy, c)
	}
	t.mu.Unlock()
}

func (t *connTracker) busyCount() int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return len(t.busy)
}

func listenReusePort(addr string) (net.Listener, error) {
	lc := net.ListenConfig{
		Control: func(network, address string, c syscall.RawConn) error {
			var sockErr error
			if err := c.Control(func(fd uintptr) {
				if err := unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEADDR, 1); err != nil {
					sockErr = err
					return
				}
				if err := unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEPORT, 1); err != nil {
					sockErr = err
				}
			}); err != nil {
				return err
			}
			return sockErr
		},
	}
	return lc.Listen(context.Background(), "tcp", addr)
}

func emitJSON(v any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func main() {
	bind := flag.String("bind", "127.0.0.1", "bind address")
	port := flag.Int("port", 8080, "listen port")
	blueURL := flag.String("blue", "http://127.0.0.1:9001", "blue backend URL")
	greenURL := flag.String("green", "http://127.0.0.1:9002", "green backend URL")
	slowURL := flag.String("slow", "http://127.0.0.1:9003", "slow backend URL")
	killURL := flag.String("kill", "http://127.0.0.1:9004", "killable backend URL")
	slotFlag := flag.String("slot", "blue", "initial active slot: blue or green")
	drainMs := flag.Int("drain-ms", 15000, "graceful drain timeout in milliseconds")
	flag.Parse()

	bluePort, err := parsePort(*blueURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid --blue: %v\n", err)
		os.Exit(1)
	}
	greenPort, err := parsePort(*greenURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid --green: %v\n", err)
		os.Exit(1)
	}
	slowPort, err := parsePort(*slowURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid --slow: %v\n", err)
		os.Exit(1)
	}
	killPort, err := parsePort(*killURL)
	if err != nil {
		fmt.Fprintf(os.Stderr, "invalid --kill: %v\n", err)
		os.Exit(1)
	}

	rootDir, err := os.MkdirTemp("", "bay-proxy-soak-*")
	if err != nil {
		fmt.Fprintf(os.Stderr, "mkdirtemp: %v\n", err)
		os.Exit(1)
	}
	defer os.RemoveAll(rootDir)

	store, err := state.Open(filepath.Join(rootDir, "state.json"))
	if err != nil {
		fmt.Fprintf(os.Stderr, "state.Open: %v\n", err)
		os.Exit(1)
	}

	activeSlot := "blue"
	initialPort := bluePort
	if *slotFlag == "green" {
		activeSlot = "green"
		initialPort = greenPort
	}

	apps := []state.App{
		{Name: "app", Env: "soak", Domains: []string{"app.example.test"}, Port: initialPort},
		{Name: "slow", Env: "soak", Domains: []string{"slow.example.test"}, Port: slowPort},
		{Name: "kill", Env: "soak", Domains: []string{"kill.example.test"}, Port: killPort},
	}
	for _, a := range apps {
		if err := store.Upsert(a); err != nil {
			fmt.Fprintf(os.Stderr, "store.Upsert(%s): %v\n", a.Name, err)
			os.Exit(1)
		}
	}
	if err := store.SetHostPort("app/soak", initialPort); err != nil {
		fmt.Fprintf(os.Stderr, "store.SetHostPort: %v\n", err)
		os.Exit(1)
	}

	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	bayProxy := proxy.New(rootDir, store, logger)
	startedAt := time.Now()
	var swaps atomic.Int64
	var slotMu sync.RWMutex
	var shuttingDown atomic.Bool

	tracker := newConnTracker()

	handler := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host := r.Host
		if h, _, splitErr := net.SplitHostPort(host); splitErr == nil {
			host = h
		}
		if r.URL.Path == "/__soak/status" && (host == "127.0.0.1" || host == "localhost" || host == "status.internal") {
			slotMu.RLock()
			curSlot := activeSlot
			slotMu.RUnlock()
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"pid":               os.Getpid(),
				"slot":              curSlot,
				"swaps":             swaps.Load(),
				"uptimeSec":         int(time.Since(startedAt).Seconds()),
				"pendingRequests":   tracker.busyCount(),
				"pendingWebSockets": tracker.ws.Load(),
				"shuttingDown":      shuttingDown.Load(),
			})
			return
		}
		bayProxy.ServeHTTP(w, r)
	})

	addr := net.JoinHostPort(*bind, strconv.Itoa(*port))
	ln, err := listenReusePort(addr)
	if err != nil {
		fmt.Fprintf(os.Stderr, "listen %s: %v\n", addr, err)
		os.Exit(1)
	}

	srv := &http.Server{
		Handler:     handler,
		ConnState:   tracker.onState,
		IdleTimeout: 120 * time.Second,
	}

	served := make(chan struct{})
	go func() {
		defer close(served)
		if serveErr := srv.Serve(ln); serveErr != nil && !errors.Is(serveErr, http.ErrServerClosed) && !shuttingDown.Load() {
			fmt.Fprintf(os.Stderr, "serve error: %v\n", serveErr)
		}
	}()

	emitJSON(map[string]any{
		"event": "ready",
		"pid":   os.Getpid(),
		"bind":  *bind,
		"port":  *port,
		"slot":  activeSlot,
		"ts":    time.Now().UTC().Format(time.RFC3339Nano),
	})

	sigCh := make(chan os.Signal, 4)
	signal.Notify(sigCh, syscall.SIGUSR1, syscall.SIGTERM, syscall.SIGINT)

	for sig := range sigCh {
		if sig == syscall.SIGUSR1 {
			slotMu.Lock()
			var nextPort int
			if activeSlot == "blue" {
				activeSlot = "green"
				nextPort = greenPort
			} else {
				activeSlot = "blue"
				nextPort = bluePort
			}
			curSlot := activeSlot
			slotMu.Unlock()

			if err := store.SetHostPort("app/soak", nextPort); err != nil {
				fmt.Fprintf(os.Stderr, "swap failed: %v\n", err)
				continue
			}
			n := swaps.Add(1)
			emitJSON(map[string]any{
				"event": "swap",
				"pid":   os.Getpid(),
				"slot":  curSlot,
				"swaps": n,
				"ts":    time.Now().UTC().Format(time.RFC3339Nano),
			})
			continue
		}

		// SIGTERM / SIGINT: handedServer-style graceful drain.
		shuttingDown.Store(true)
		emitJSON(map[string]any{
			"event":           "drain_start",
			"signal":          sig.String(),
			"pid":             os.Getpid(),
			"pendingRequests": tracker.busyCount(),
			"ts":              time.Now().UTC().Format(time.RFC3339Nano),
		})

		_ = ln.Close()
		ctx, cancel := context.WithTimeout(context.Background(), time.Duration(*drainMs)*time.Millisecond)
		select {
		case <-served:
		case <-ctx.Done():
		}

		tick := time.NewTicker(5 * time.Millisecond)
		for tracker.busyCount() > 0 {
			select {
			case <-ctx.Done():
				goto doneDrain
			case <-tick.C:
			}
		}
	doneDrain:
		tick.Stop()
		_ = srv.Shutdown(ctx)
		cancel()

		emitJSON(map[string]any{
			"event": "drain_done",
			"pid":   os.Getpid(),
			"ts":    time.Now().UTC().Format(time.RFC3339Nano),
		})
		return
	}
}
