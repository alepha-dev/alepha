package proxy

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strconv"
	"testing"

	"github.com/alepha-dev/bay/internal/state"
)

// appEchoingHeaders starts a stand-in app that answers with the headers and
// Host it received, as JSON.
func appEchoingHeaders(t *testing.T, port int) {
	t.Helper()
	l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		t.Fatal(err)
	}
	srv := &httptest.Server{
		Listener: l,
		Config: &http.Server{Handler: http.HandlerFunc(
			func(w http.ResponseWriter, r *http.Request) {
				seen := map[string][]string{"Host": {r.Host}}
				for name, values := range r.Header {
					seen[name] = values
				}
				_ = json.NewEncoder(w).Encode(seen)
			})},
	}
	srv.Start()
	t.Cleanup(srv.Close)
}

// cloudflareRequest is a request as a `cloudflared` replica forwards it: plain
// HTTP from the bridge, with Cloudflare's headers and a forged one from
// another edge.
func cloudflareRequest() *http.Request {
	req := httptest.NewRequest(http.MethodGet, "http://app.example.com/orders?x=1", nil)
	req.RemoteAddr = "10.254.254.2:51234"
	req.Header.Set("Cf-Connecting-Ip", "203.0.113.7")
	req.Header.Set("Cf-Ipcountry", "FR")
	req.Header.Set("Cf-Region-Code", "IDF")
	req.Header.Set("Cf-Ray", "8a1b2c3d4e5f-CDG")
	req.Header.Set("X-Forwarded-For", "203.0.113.7")
	req.Header.Set("X-Forwarded-Proto", "http")
	req.Header.Set("True-Client-Ip", "198.51.100.1")
	req.Header.Set("Cf-Connecting-Ipv6", "2001:db8::1")
	req.Header.Set("X-Vercel-Ip-Country", "US")
	return req
}

func seenBy(t *testing.T, rec *httptest.ResponseRecorder) map[string][]string {
	t.Helper()
	if rec.Code != http.StatusOK {
		t.Fatalf("status %d: %s", rec.Code, rec.Body.String())
	}
	var seen map[string][]string
	if err := json.Unmarshal(rec.Body.Bytes(), &seen); err != nil {
		t.Fatal(err)
	}
	return seen
}

func one(seen map[string][]string, name string) string {
	if v := seen[http.CanonicalHeaderKey(name)]; len(v) > 0 {
		return v[0]
	}
	return ""
}

func TestTheSameRequestLosesEdgeHeadersInPublicAndKeepsThemAtTheFrontDoor(t *testing.T) {
	port := freePort(t)
	appEchoingHeaders(t, port)
	p := newTestProxy(t)

	pub := httptest.NewRecorder()
	p.forward(pub, cloudflareRequest(), appAt(port))
	public := seenBy(t, pub)
	for _, name := range []string{"Cf-Connecting-Ip", "Cf-Ipcountry", "Cf-Region-Code", "True-Client-Ip", "X-Vercel-Ip-Country"} {
		if one(public, name) != "" {
			t.Errorf("the public listener let %s through", name)
		}
	}

	fd := httptest.NewRecorder()
	req := cloudflareRequest()
	p.forward(fd, req.WithContext(withFrontDoor(req)), appAt(port))
	front := seenBy(t, fd)
	for name, want := range map[string]string{
		"Cf-Connecting-Ip":  "203.0.113.7",
		"Cf-Ipcountry":      "FR",
		"Cf-Region-Code":    "IDF",
		"Cf-Ray":            "8a1b2c3d4e5f-CDG",
		"X-Forwarded-Proto": "https",
		"X-Forwarded-Host":  "app.example.com",
		"Host":              "app.example.com",
	} {
		if got := one(front, name); got != want {
			t.Errorf("front door: %s = %q, want %q", name, got, want)
		}
	}
	for _, name := range []string{"True-Client-Ip", "Cf-Connecting-Ipv6", "X-Vercel-Ip-Country"} {
		if one(front, name) != "" {
			t.Errorf("the front door let %s through: only Cloudflare's own headers are kept", name)
		}
	}
	if one(front, "X-Request-Id") == "" {
		t.Error("the front door must mint a request id like the public proxy")
	}
}

func TestFrontDoorForwardedForIsTheClientAloneWithNoPeerAppended(t *testing.T) {
	port := freePort(t)
	appEchoingHeaders(t, port)
	p := newTestProxy(t)

	req := cloudflareRequest()
	req.Header.Set("X-Forwarded-For", "6.6.6.6, 203.0.113.7")
	rec := httptest.NewRecorder()
	p.forward(rec, req.WithContext(withFrontDoor(req)), appAt(port))
	if got := seenBy(t, rec)["X-Forwarded-For"]; len(got) != 1 || got[0] != "203.0.113.7" {
		t.Fatalf("X-Forwarded-For = %q, want the cf-connecting-ip alone", got)
	}

	// Without a client address from Cloudflare, the replica is never named.
	bare := cloudflareRequest()
	bare.Header.Del("Cf-Connecting-Ip")
	rec = httptest.NewRecorder()
	p.forward(rec, bare.WithContext(withFrontDoor(bare)), appAt(port))
	if got := seenBy(t, rec)["X-Forwarded-For"]; len(got) != 0 {
		t.Fatalf("X-Forwarded-For = %q, want none", got)
	}
}

func TestFrontDoorRoutesByHostAndNeverRedirects(t *testing.T) {
	port := freePort(t)
	appEchoingHeaders(t, port)
	store, err := state.Open(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	p := New(t.TempDir(), store, newTestProxy(t).log)
	if err := p.store.Upsert(state.App{Name: "demo", Env: "production", Port: port, Domains: []string{"app.example.com"}}); err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	p.FrontDoor("10.254.254.2").ServeHTTP(rec, cloudflareRequest())
	if got := one(seenBy(t, rec), "X-Forwarded-Proto"); got != "https" {
		t.Fatalf("X-Forwarded-Proto = %q", got)
	}

	rec = httptest.NewRecorder()
	unknown := cloudflareRequest()
	unknown.Host = "nobody.example.com"
	p.FrontDoor("10.254.254.2").ServeHTTP(rec, unknown)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("an unknown host must 404 at the front door too, got %d", rec.Code)
	}
}

func withFrontDoor(r *http.Request) context.Context {
	return context.WithValue(r.Context(), frontDoorKey{}, true)
}

func TestFrontDoorRefusesAnyPeerButAReplicaAndMarksWhatAnAppAnswered(t *testing.T) {
	port := freePort(t)
	appEchoingHeaders(t, port)
	store, err := state.Open(filepath.Join(t.TempDir(), "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	p := New(t.TempDir(), store, newTestProxy(t).log)
	if err := p.store.Upsert(state.App{Name: "demo", Env: "production", Port: port, Domains: []string{"app.example.com"}}); err != nil {
		t.Fatal(err)
	}
	door := p.FrontDoor("10.254.254.2", "10.254.254.3")

	// Another container on the host, forging Cloudflare's headers.
	forged := cloudflareRequest()
	forged.RemoteAddr = "172.17.0.5:40000"
	rec := httptest.NewRecorder()
	door.ServeHTTP(rec, forged)
	if rec.Code != http.StatusForbidden {
		t.Fatalf("a peer that is not a replica got %d", rec.Code)
	}

	rec = httptest.NewRecorder()
	door.ServeHTTP(rec, cloudflareRequest())
	if rec.Header().Get(FrontDoorHeader) == "" {
		t.Fatal("an app's answer through the front door carries Bay's mark")
	}

	// Bay's own 404 for a Host it serves nothing for is not an app answering.
	unknown := cloudflareRequest()
	unknown.Host = "nobody.example.com"
	rec = httptest.NewRecorder()
	door.ServeHTTP(rec, unknown)
	if rec.Header().Get(FrontDoorHeader) != "" {
		t.Fatal("no mark without an app")
	}

	// The public listener never marks.
	rec = httptest.NewRecorder()
	p.ServeHTTP(rec, cloudflareRequest())
	if rec.Header().Get(FrontDoorHeader) != "" {
		t.Fatal("the public listener must not mark a response")
	}
}
