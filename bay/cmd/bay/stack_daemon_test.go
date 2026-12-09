package main

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/alepha-dev/bay/internal/health"
	"github.com/alepha-dev/bay/internal/naming"
	"github.com/alepha-dev/bay/internal/proxy"
	"github.com/alepha-dev/bay/internal/runner"
	"github.com/alepha-dev/bay/internal/stack"
	"github.com/alepha-dev/bay/internal/state"
)

// tarGz packs files into a gzip tar under dir, answering its path.
func tarGz(t *testing.T, dir, name string, files map[string]string) string {
	t.Helper()
	var buf bytes.Buffer
	gz := gzip.NewWriter(&buf)
	tw := tar.NewWriter(gz)
	for n, body := range files {
		if err := tw.WriteHeader(&tar.Header{Name: n, Typeflag: tar.TypeReg, Mode: 0o644, Size: int64(len(body))}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write([]byte(body)); err != nil {
			t.Fatal(err)
		}
	}
	tw.Close()
	gz.Close()
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

func shopCompose(nginxTag string) string {
	return `services:
  cache:
    image: redis:7-alpine
    volumes: [cachedata:/data]
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 1s
      timeout: 3s
      retries: 20
  web:
    image: nginx:` + nginxTag + `
    ports: ["8080:80"]
    x-lore:
      routes: ["@"]
  api:
    x-lore:
      app: shop-api
      routes: ["api"]
volumes:
  cachedata:
`
}

// pingApp is an archive whose app answers with what Redis says to PING,
// reached by its service name on the stack's network.
const pingApp = `
const http = require("node:http");
const net = require("node:net");
const ping = () => new Promise((resolve) => {
  const s = net.connect(6379, "cache", () => s.write("PING\r\n"));
  s.on("data", (d) => { resolve(d.toString().trim()); s.end(); });
  s.on("error", (e) => resolve("error: " + e.message));
});
http.createServer(async (req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(JSON.stringify({ ready: true, redis: await ping() }));
}).listen(Number(process.env.SERVER_PORT), process.env.SERVER_HOST);
`

func TestStackDeployDaemon(t *testing.T) {
	d := daemonDocker(t)
	requireComposeCLI(t)
	root := daemonRoot(t, d)
	store, err := state.Open(filepath.Join(root, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err := store.SetBaseDomain("bay.test"); err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	router := proxy.New(root, store, log)
	s := &server{root: root, store: store, runner: d, probe: &health.Probe{}, log: log,
		router: router, keepReleases: defaultKeepReleases, readyWait: 20 * time.Second}
	front := httptest.NewServer(router)
	defer front.Close()

	env := "st" + strconv.FormatInt(time.Now().UnixNano()%1e9, 36)
	t.Cleanup(func() {
		_ = d.Remove(memberKey("shop", env, "api"), true)
		_ = d.DiscardCandidate(memberKey("shop", env, "api"))
		_ = stack.Down(stack.Dir(root, "shop", env), naming.StackProject("shop", env), true)
	})
	get := func(host string) (int, string) {
		req, _ := http.NewRequest(http.MethodGet, front.URL+"/", nil)
		req.Host = host
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			return 0, err.Error()
		}
		defer res.Body.Close()
		body, _ := io.ReadAll(res.Body)
		return res.StatusCode, string(body)
	}
	base := "shop-" + env + ".bay.test"
	bundles := t.TempDir()

	var webStarted time.Time
	t.Run("a stack deploys: services healthy, the routed one served, the app pending", func(t *testing.T) {
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env,
			Bundle: tarGz(t, bundles, "r1.tar.gz", map[string]string{"compose.yml": shopCompose("1.29-alpine")})})
		if err != nil {
			t.Fatal(err)
		}
		if out.Revision != 1 || strings.Join(out.Plan.Created, ",") != "api,cache,web" || len(out.Pending) != 1 {
			t.Fatalf("outcome = %+v", out)
		}
		if !strings.HasPrefix(out.Digests["web"].(string), "nginx:1.29-alpine@sha256:") {
			t.Fatalf("digests = %v", out.Digests)
		}
		if status, body := get(base); status != 200 || !strings.Contains(body, "nginx") {
			t.Fatalf("web: %d %.80s", status, body)
		}
		// The app service records which app it runs: how the framework's
		// BayAdapter finds the service to deploy into from `bay list`.
		if api, _ := s.store.Get(memberKey("shop", env, "api")); api.StackApp != "shop-api" || api.ServiceKind != "app" {
			t.Fatalf("api member = %+v", api)
		}
		if !d.Running(memberKey("shop", env, "cache")) {
			t.Fatal("the cache member is not found running under its Bay name")
		}
		u, ok := d.Usage(memberKey("shop", env, "web"))
		if !ok {
			t.Fatal("no usage for web")
		}
		webStarted = u.StartedAt
	})

	t.Run("an artifact deployed into the app service reaches its services by name", func(t *testing.T) {
		artifact := tarGz(t, bundles, "api.tar.gz", map[string]string{
			"manifest.json": `{"project": "api", "runtimes": [{"runtime": "node", "entry": "index.node.js", "runtimeVersion": "26"}]}`,
			"index.node.js": pingApp,
		})
		if _, failure := s.deployArtifact(context.Background(), deployArtifactOptions{
			Artifact: artifact, Name: state.MemberName("shop", "api"), Env: env}); failure != nil {
			t.Fatalf("deploy: %v", failure)
		}
		status, body := get("api." + base)
		if status != 200 || !strings.Contains(body, `"redis":"+PONG"`) {
			t.Fatalf("api: %d %s", status, body)
		}
		if u, _ := d.Usage(memberKey("shop", env, "web")); !u.StartedAt.Equal(webStarted) {
			t.Fatal("deploying the app service recreated another service")
		}
	})

	t.Run("reapplying the revision changes nothing and recreates nothing", func(t *testing.T) {
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env})
		if err != nil {
			t.Fatal(err)
		}
		if len(out.Plan.Created)+len(out.Plan.Changed)+len(out.Plan.Removed) != 0 {
			t.Fatalf("plan = %+v", out.Plan)
		}
		if u, _ := d.Usage(memberKey("shop", env, "web")); !u.StartedAt.Equal(webStarted) {
			t.Fatalf("web was recreated: %v -> %v", webStarted, u.StartedAt)
		}
	})

	var cacheStarted time.Time
	t.Run("a new revision recreates only the service it changes", func(t *testing.T) {
		u, _ := d.Usage(memberKey("shop", env, "cache"))
		cacheStarted = u.StartedAt
		dry, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env, DryRun: true,
			Bundle: tarGz(t, bundles, "r2.tar.gz", map[string]string{"compose.yml": shopCompose("1.28-alpine")})})
		if err != nil {
			t.Fatal(err)
		}
		if strings.Join(dry.Plan.Changed, ",") != "web" || len(dry.Plan.Created) != 0 ||
			strings.Join(dry.Plan.Fields["web"], ",") != "image" {
			t.Fatalf("dry plan = %+v", dry.Plan)
		}
		if len(dry.Warnings) != 1 || !strings.Contains(dry.Warnings[0], "service web has no healthcheck") {
			t.Fatalf("warnings = %v", dry.Warnings)
		}
		if env, _ := store.StackEnv("shop", env); env.Revision != 1 {
			t.Fatalf("a dry run moved the revision to %d", env.Revision)
		}
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env,
			Bundle: tarGz(t, bundles, "r2b.tar.gz", map[string]string{"compose.yml": shopCompose("1.28-alpine")})})
		if err != nil {
			t.Fatal(err)
		}
		if out.Revision != 2 || !strings.HasPrefix(out.Digests["web"].(string), "nginx:1.28-alpine@") {
			t.Fatalf("outcome = %+v", out)
		}
		if u, _ := d.Usage(memberKey("shop", env, "cache")); !u.StartedAt.Equal(cacheStarted) {
			t.Fatal("the cache was recreated by a revision that did not change it")
		}
		if status, _ := get(base); status != 200 {
			t.Fatalf("web after the revision: %d", status)
		}
	})

	t.Run("a rollback reapplies the earlier revision with its recorded digests", func(t *testing.T) {
		before, _ := store.StackEnv("shop", env)
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env, Revision: 1})
		if err != nil {
			t.Fatal(err)
		}
		if out.Revision != 1 || out.Digests["web"] != before.Revisions[0].Digests["web"] {
			t.Fatalf("outcome = %+v", out)
		}
		if status, body := get("api." + base); status != 200 || !strings.Contains(body, "PONG") {
			t.Fatalf("api after the rollback: %d %s", status, body)
		}
	})

	t.Run("an environment route serves a full domain at once", func(t *testing.T) {
		domain := "www-" + env + ".example.test"
		rec := httptest.NewRecorder()
		s.controlMux().ServeHTTP(rec, httptest.NewRequest(http.MethodPut, "/stacks/shop/"+env+"/routes",
			strings.NewReader(`{"service": "web", "domain": "`+domain+`"}`)))
		if rec.Code != 200 {
			t.Fatalf("%d %s", rec.Code, rec.Body.String())
		}
		if status, body := get(domain); status != 200 || !strings.Contains(body, "nginx") {
			t.Fatalf("%s: %d %.80s", domain, status, body)
		}
		if status, _ := get(base); status != 200 {
			t.Fatalf("the label route stopped serving: %d", status)
		}
	})

	t.Run("a third revision prunes the oldest and the image only it pinned", func(t *testing.T) {
		before, _ := store.StackEnv("shop", env)
		oldest := before.Revisions[0]
		if _, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "shop", Env: env,
			Bundle: tarGz(t, bundles, "r3.tar.gz", map[string]string{"compose.yml": shopCompose("1.27-alpine")})}); err != nil {
			t.Fatal(err)
		}
		after, _ := store.StackEnv("shop", env)
		for _, r := range after.Revisions {
			if r.Number == oldest.Number {
				t.Fatalf("revision %d was kept: %+v", oldest.Number, after.Revisions)
			}
		}
		if _, err := os.Stat(stack.RevisionDir(root, "shop", env, oldest.Number)); !os.IsNotExist(err) {
			t.Fatal("the pruned revision's directory is still there")
		}
		if out, err := exec.Command("docker", "image", "inspect", oldest.Digests["web"]).CombinedOutput(); err == nil {
			t.Fatalf("the image only revision %d pinned is still present: %s", oldest.Number, out)
		}
	})

	t.Run("stop takes services and apps out, durably; start brings them back", func(t *testing.T) {
		if err := s.stopStack("shop", env); err != nil {
			t.Fatal(err)
		}
		if d.Running(memberKey("shop", env, "cache")) || d.Running(memberKey("shop", env, "api")) {
			t.Fatal("a member is still running after stop")
		}
		if se, _ := store.StackEnv("shop", env); !se.Stopped {
			t.Fatal("the stop intent was not recorded")
		}
		if err := s.startStack("shop", env); err != nil {
			t.Fatal(err)
		}
		if status, body := get("api." + base); status != 200 || !strings.Contains(body, "PONG") {
			t.Fatalf("api after start: %d %s", status, body)
		}
	})

	t.Run("a purge needs confirming, then deletes the volumes and forgets the environment", func(t *testing.T) {
		mux := s.controlMux()
		rec := httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/stacks/shop/"+env+"?purge=1", nil))
		if rec.Code != 409 || !strings.Contains(rec.Body.String(), "cachedata") {
			t.Fatalf("unconfirmed purge: %d %s", rec.Code, rec.Body.String())
		}
		rec = httptest.NewRecorder()
		mux.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, "/stacks/shop/"+env+"?purge=1&confirm=shop/"+env, nil))
		if rec.Code != 200 || !strings.Contains(rec.Body.String(), "shop-"+env+"_cachedata") {
			t.Fatalf("confirmed purge: %d %s", rec.Code, rec.Body.String())
		}
		if _, ok := store.StackEnv("shop", env); ok || len(store.StackMembers("shop", env)) != 0 {
			t.Fatal("the environment or its members were kept")
		}
		if out, err := exec.Command("docker", "volume", "inspect", "shop-"+env+"_cachedata").CombinedOutput(); err == nil {
			t.Fatalf("the volume survived the purge: %s", out)
		}
	})
}

// requireComposeCLI is the stack package's requireCompose, for this package.
func requireComposeCLI(t *testing.T) {
	t.Helper()
	if err := exec.Command(stack.ComposeCommand, "compose", "version").Run(); err != nil {
		if os.Getenv("BAY_REQUIRE_DOCKER") == "1" {
			t.Fatalf("BAY_REQUIRE_DOCKER=1 but docker compose is not available: %v", err)
		}
		t.Skipf("docker compose is not available (%v)", err)
	}
}

/*
An image given by digest is pulled when the host lacks it, a missing image
fails a deploy before anything is recreated, and a `compose up` that fails
halfway leaves the environment running the revision it ran before (#Q4843).
*/
func TestStackImagesAndFailedApplyDaemon(t *testing.T) {
	d := daemonDocker(t)
	requireComposeCLI(t)
	root := daemonRoot(t, d)
	store, err := state.Open(filepath.Join(root, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	s := &server{root: root, store: store, runner: d, probe: &health.Probe{}, log: log, keepReleases: defaultKeepReleases}
	env := "im" + strconv.FormatInt(time.Now().UnixNano()%1e9, 36)
	t.Cleanup(func() { _ = stack.Down(stack.Dir(root, "imgs", env), naming.StackProject("imgs", env), true) })
	bundles := t.TempDir()

	// busybox:1.36 by digest, then off the host: no other test uses that tag.
	if out, err := exec.Command("docker", "pull", "busybox:1.36").CombinedOutput(); err != nil {
		t.Fatalf("docker pull: %v\n%s", err, out)
	}
	out, err := exec.Command("docker", "image", "inspect", "--format", "{{index .RepoDigests 0}}", "busybox:1.36").Output()
	if err != nil {
		t.Fatal(err)
	}
	byDigest := strings.TrimSpace(string(out))
	if !strings.Contains(byDigest, "@sha256:") {
		t.Fatalf("no repo digest: %q", byDigest)
	}
	if out, err := exec.Command("docker", "rmi", "busybox:1.36").CombinedOutput(); err != nil {
		t.Fatalf("docker rmi: %v\n%s", err, out)
	}
	if err := exec.Command("docker", "image", "inspect", byDigest).Run(); err == nil {
		t.Fatalf("%s is still on the host", byDigest)
	}

	compose := func(cacheEnv, boxImage, extra string) string {
		return `services:
  cache:
    image: redis:7-alpine
    environment:
      REV: "` + cacheEnv + `"
    healthcheck:
      test: ["CMD", "redis-cli", "ping"]
      interval: 1s
      timeout: 3s
      retries: 20
  box:
    image: ` + boxImage + `
    command: ["sleep", "3600"]
` + extra
	}
	cacheName := runner.ContainerName(memberKey("imgs", env, "cache"))
	cacheEnvOf := func() string {
		out, err := exec.Command("docker", "inspect", "--format", "{{json .Config.Env}}", cacheName).Output()
		if err != nil {
			t.Fatalf("inspect %s: %v", cacheName, err)
		}
		return string(out)
	}

	t.Run("an image given by digest is pulled when the host lacks it", func(t *testing.T) {
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "imgs", Env: env,
			Bundle: tarGz(t, bundles, "r1.tar.gz", map[string]string{"compose.yml": compose("1", byDigest, "")})})
		if err != nil {
			t.Fatal(err)
		}
		if out.Digests["box"] != byDigest {
			t.Fatalf("digests = %v", out.Digests)
		}
		if !d.Running(memberKey("imgs", env, "box")) {
			t.Fatal("box is not running")
		}
	})

	var cacheStarted time.Time
	t.Run("a missing image fails the deploy before anything is recreated", func(t *testing.T) {
		u, _ := d.Usage(memberKey("imgs", env, "cache"))
		cacheStarted = u.StartedAt
		missing := strings.SplitN(byDigest, "@", 2)[0] + "@sha256:" + strings.Repeat("0", 64)
		_, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "imgs", Env: env,
			Bundle: tarGz(t, bundles, "r2.tar.gz", map[string]string{"compose.yml": compose("2", missing, "")})})
		if err == nil || !strings.Contains(err.Error(), "service box") {
			t.Fatalf("err = %v", err)
		}
		if u, _ := d.Usage(memberKey("imgs", env, "cache")); !u.StartedAt.Equal(cacheStarted) || !d.Running(memberKey("imgs", env, "cache")) {
			t.Fatal("the cache was recreated or stopped by a deploy that could not have its images")
		}
		if se, _ := store.StackEnv("imgs", env); se.Revision != 1 {
			t.Fatalf("revision = %d", se.Revision)
		}
	})

	t.Run("a failed up runs the previous revision again", func(t *testing.T) {
		broken := `  broken:
    image: ` + byDigest + `
    command: ["false"]
    restart: "no"
`
		_, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "imgs", Env: env,
			Bundle: tarGz(t, bundles, "r3.tar.gz", map[string]string{"compose.yml": compose("3", byDigest, broken)})})
		if err == nil || !strings.Contains(err.Error(), "revision 1, which the environment ran before, is running again") {
			t.Fatalf("err = %v", err)
		}
		if !d.Running(memberKey("imgs", env, "cache")) || !d.Running(memberKey("imgs", env, "box")) {
			t.Fatal("a service of revision 1 is not running after the failed deploy")
		}
		if e := cacheEnvOf(); !strings.Contains(e, `"REV=1"`) {
			t.Fatalf("the cache does not run revision 1's definition: %s", e)
		}
		if se, _ := store.StackEnv("imgs", env); se.Revision != 1 {
			t.Fatalf("revision = %d", se.Revision)
		}
	})

	t.Run("a rollback pulls the pinned image again when it was pruned", func(t *testing.T) {
		if _, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "imgs", Env: env,
			Bundle: tarGz(t, bundles, "r4.tar.gz", map[string]string{"compose.yml": compose("4", "redis:7-alpine", "")})}); err != nil {
			t.Fatal(err)
		}
		if out, err := exec.Command("docker", "rmi", byDigest).CombinedOutput(); err != nil {
			t.Fatalf("docker rmi: %v\n%s", err, out)
		}
		out, err := s.deployStack(context.Background(), stackDeployOptions{Stack: "imgs", Env: env, Revision: 1})
		if err != nil {
			t.Fatal(err)
		}
		if out.Digests["box"] != byDigest || !d.Running(memberKey("imgs", env, "box")) {
			t.Fatalf("outcome = %+v", out)
		}
	})
}
