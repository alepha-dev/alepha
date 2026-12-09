package main

import (
	"archive/tar"
	"compress/gzip"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"testing"

	"github.com/alepha-dev/bay/internal/connector"
	"github.com/alepha-dev/bay/internal/stack"
	"github.com/alepha-dev/bay/internal/state"
)

func TestStackVarsAPI(t *testing.T) {
	f := newDeployFixture(t)
	mux := f.server.controlMux()
	do := func(method, path, body string) (int, map[string]any) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		var out map[string]any
		_ = json.Unmarshal(rec.Body.Bytes(), &out)
		return rec.Code, out
	}

	t.Run("set answers what changed and list answers names only", func(t *testing.T) {
		code, out := do(http.MethodPut, "/stacks/umami/production/vars", "APP_SECRET=s3cret\nDB_PASSWORD=p\n")
		if code != 200 || len(out["changed"].([]any)) != 2 {
			t.Fatalf("%d %v", code, out)
		}
		code, out = do(http.MethodGet, "/stacks/umami/production/vars", "")
		raw, _ := json.Marshal(out)
		if code != 200 || strings.Contains(string(raw), "s3cret") || !strings.Contains(string(raw), "APP_SECRET") {
			t.Fatalf("%d %s", code, raw)
		}
	})

	t.Run("unset removes", func(t *testing.T) {
		code, out := do(http.MethodDelete, "/stacks/umami/production/vars?key=DB_PASSWORD", "")
		if code != 200 || len(out["removed"].([]any)) != 1 {
			t.Fatalf("%d %v", code, out)
		}
	})

	t.Run("a malformed stack or environment name is refused", func(t *testing.T) {
		if code, _ := do(http.MethodPut, "/stacks/Umami_1/production/vars", "X=1"); code != 400 {
			t.Fatalf("code = %d", code)
		}
	})
}

func TestStackRoutesAPI(t *testing.T) {
	f := newDeployFixture(t)
	mux := f.server.controlMux()
	do := func(method, path, body string) (int, string) {
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(method, path, strings.NewReader(body)))
		return rec.Code, rec.Body.String()
	}

	t.Run("a route is recorded before the first deploy and listed", func(t *testing.T) {
		code, body := do(http.MethodPut, "/stacks/umami/production/routes", `{"service": "umami", "domain": "Analytics.Bob.dev"}`)
		if code != 200 || !strings.Contains(body, "first `bay stack deploy`") {
			t.Fatalf("%d %s", code, body)
		}
		_, body = do(http.MethodGet, "/stacks/umami/production/routes", "")
		if !strings.Contains(body, `"analytics.bob.dev"`) {
			t.Fatalf("list = %s", body)
		}
	})

	t.Run("the same domain twice, a wildcard or a malformed one is refused", func(t *testing.T) {
		if code, _ := do(http.MethodPut, "/stacks/umami/production/routes", `{"service": "umami", "domain": "analytics.bob.dev"}`); code != 409 {
			t.Fatalf("duplicate: %d", code)
		}
		for _, bad := range []string{"*.bob.dev", "localhost", "bob dev.com"} {
			if code, _ := do(http.MethodPut, "/stacks/umami/production/routes", `{"service": "umami", "domain": "`+bad+`"}`); code != 400 {
				t.Errorf("%q: %d", bad, code)
			}
		}
	})

	t.Run("a domain another instance serves is refused", func(t *testing.T) {
		if code, body := do(http.MethodPut, "/stacks/umami/staging/routes", `{"service": "umami", "domain": "analytics.bob.dev"}`); code != 409 {
			t.Fatalf("%d %s", code, body)
		}
	})

	t.Run("removing a route that is not there is a 404", func(t *testing.T) {
		if code, _ := do(http.MethodDelete, "/stacks/umami/production/routes?domain=nope.bob.dev", ""); code != 404 {
			t.Fatalf("code = %d", code)
		}
		if code, _ := do(http.MethodDelete, "/stacks/umami/production/routes?domain=analytics.bob.dev", ""); code != 200 {
			t.Fatalf("code = %d", code)
		}
	})
}

func TestStackCLIHelpers(t *testing.T) {
	t.Run("a member deploy becomes the member app's deploy", func(t *testing.T) {
		args, ok := memberDeployArgs([]string{"crm/staging/api", "-"})
		if !ok || strings.Join(args, " ") != "- --name crm.api --env staging" {
			t.Fatalf("args = %v", args)
		}
		args, _ = memberDeployArgs([]string{"crm/staging/api", "--image", "r@sha256:x", "--port", "3000"})
		if strings.Join(args, " ") != "--image r@sha256:x --port 3000 --name crm.api --env staging" {
			t.Fatalf("args = %v", args)
		}
		if _, ok := memberDeployArgs([]string{"app.tar.zst", "--name", "x"}); ok {
			t.Fatal("an ordinary deploy was taken for a member deploy")
		}
	})

	t.Run("a bundle directory packs its files, without .git or node_modules", func(t *testing.T) {
		dir := t.TempDir()
		for path, body := range map[string]string{
			"compose.yml": "services: {}\n", "conf/mosquitto.conf": "x", ".git/HEAD": "ref", "node_modules/a/i.js": "x",
		} {
			_ = os.MkdirAll(filepath.Dir(filepath.Join(dir, path)), 0o755)
			_ = os.WriteFile(filepath.Join(dir, path), []byte(body), 0o644)
		}
		packed, err := packBundle(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer os.Remove(packed)
		f, _ := os.Open(packed)
		defer f.Close()
		gz, _ := gzip.NewReader(f)
		tr := tar.NewReader(gz)
		var names []string
		for {
			h, err := tr.Next()
			if err != nil {
				break
			}
			names = append(names, h.Name)
		}
		sort.Strings(names)
		if strings.Join(names, ",") != "compose.yml,conf/mosquitto.conf" {
			t.Fatalf("packed = %v", names)
		}
		if _, err := packBundle(t.TempDir()); err == nil {
			t.Fatal("a directory with no compose file was packed")
		}
	})

	t.Run("list and show answer the recorded environments and members", func(t *testing.T) {
		f := newDeployFixture(t)
		_ = f.server.store.MutateStackEnv("umami", "production", func(e *state.StackEnv) error {
			e.Revision = 1
			e.Revisions = []state.StackRevision{{Number: 1}}
			return nil
		})
		_ = f.server.store.Upsert(state.App{Name: "umami.db", Env: "production", Stack: "umami", Service: "db", ServiceKind: "service"})
		mux := f.server.controlMux()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stacks", nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"stack":"umami"`) {
			t.Fatalf("%d %s", rec.Code, rec.Body.String())
		}
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stacks/umami/production", nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), `"service":"db"`) {
			t.Fatalf("%d %s", rec.Code, rec.Body.String())
		}
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/stacks/nope/production", nil))
		if rec.Code != 404 {
			t.Fatalf("unknown: %d", rec.Code)
		}
	})
}

// A domain moved from a service the revision removes to another service of the
// same environment is the deploy's to move, not a conflict: the members it
// drops release their domains in the same deploy.
func TestStackDomainMovesWithinAnEnvironment(t *testing.T) {
	f := newDeployFixture(t)
	s := f.server
	for _, a := range []state.App{
		{Name: state.MemberName("crm", "proxy"), Env: "dev", Stack: "crm", Service: "proxy", ServiceKind: "service",
			Domains: []string{"hub.crm.example", "sso.crm.example", "status.crm.example"}},
		{Name: "blog", Env: "production", Domains: []string{"blog.example"}},
	} {
		if err := s.store.Upsert(a); err != nil {
			t.Fatal(err)
		}
	}
	routes := []connector.StackRoute{{Service: "hub", Domain: "hub.crm.example"}, {Service: "keycloak", Domain: "sso.crm.example"}}
	lore := map[string]stack.XLore{"hub": {}, "keycloak": {}}

	t.Run("Lore's routes may name a domain another service of the environment holds", func(t *testing.T) {
		if err := s.applyStackSettings("crm", "dev", "", &routes); err != nil {
			t.Fatal(err)
		}
	})

	t.Run("the deploy resolves it to its new service", func(t *testing.T) {
		se, _ := s.store.StackEnv("crm", "dev")
		out, err := s.stackDomains("crm", "dev", se, lore, "")
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(out["hub"], ",") != "hub.crm.example" || strings.Join(out["keycloak"], ",") != "sso.crm.example" {
			t.Fatalf("domains = %v", out)
		}
	})

	t.Run("bay stack route add stays strict: it records before it reapplies", func(t *testing.T) {
		rec := httptest.NewRecorder()
		f.server.controlMux().ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/stacks/crm/dev/routes",
			strings.NewReader(`{"service": "hub", "domain": "status.crm.example"}`)))
		if rec.Code != 409 || !strings.Contains(rec.Body.String(), "crm.proxy/dev") {
			t.Fatalf("%d %s", rec.Code, rec.Body.String())
		}
	})

	t.Run("a domain another instance serves is still refused", func(t *testing.T) {
		other := []connector.StackRoute{{Service: "hub", Domain: "blog.example"}}
		if err := s.applyStackSettings("crm", "dev", "", &other); err == nil || !strings.Contains(err.Error(), "already served by blog/production") {
			t.Fatalf("err = %v", err)
		}
		se := state.StackEnv{Routes: []state.StackRoute{{Service: "hub", Domain: "blog.example"}}}
		if _, err := s.stackDomains("crm", "dev", se, lore, ""); err == nil || !strings.Contains(err.Error(), "already served by blog/production") {
			t.Fatalf("err = %v", err)
		}
	})

	t.Run("one domain routed to two services of the revision is refused", func(t *testing.T) {
		se := state.StackEnv{Routes: []state.StackRoute{{Service: "hub", Domain: "hub.crm.example"}, {Service: "keycloak", Domain: "hub.crm.example"}}}
		if _, err := s.stackDomains("crm", "dev", se, lore, ""); err == nil || !strings.Contains(err.Error(), "routed to both hub and keycloak") {
			t.Fatalf("err = %v", err)
		}
	})
}
