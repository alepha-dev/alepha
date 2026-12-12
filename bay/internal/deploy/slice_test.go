package deploy

import (
	"path/filepath"
	"strings"
	"testing"

	"github.com/alepha-dev/bay/internal/state"
)

// universalArtifact is one build for every runtime (#Q5007): node first, so
// node is what a deploy that names nothing runs.
func universalArtifact(t *testing.T, name string) string {
	t.Helper()
	return buildArchive(t,
		entry{name: "manifest.json", body: `{
			"project": "` + name + `",
			"runtimes": [
				{"runtime": "node", "entry": "index.node.js"},
				{"runtime": "workerd", "entry": "index.workerd.js"},
				{"runtime": "bun", "entry": "index.bun.js", "runtimeVersion": "1"}
			]
		}`},
		entry{name: "index.node.js", body: "process.exit(0)"},
		entry{name: "index.workerd.js", body: "export default {}"},
		entry{name: "index.bun.js", body: "process.exit(0)"},
	)
}

func sliceDeploy(t *testing.T, slice string) (*Result, error) {
	t.Helper()
	root := t.TempDir()
	store, err := state.Open(filepath.Join(root, "state.json"))
	if err != nil {
		t.Fatal(err)
	}
	return Run(Options{
		Root:       root,
		Artifact:   universalArtifact(t, "demo"),
		Env:        "production",
		BaseDomain: "bay.test",
		Slice:      slice,
	}, store)
}

func TestADeployRecordsTheSliceItNamed(t *testing.T) {
	res, err := sliceDeploy(t, "bun")
	if err != nil {
		t.Fatal(err)
	}
	// Recorded, so every restart reads the same slice back.
	if res.App.Runtime != "bun" {
		t.Fatalf("asked for bun, recorded %q", res.App.Runtime)
	}
}

func TestADeployNamingNoSliceRunsTheDeclaredFirst(t *testing.T) {
	res, err := sliceDeploy(t, "")
	if err != nil {
		t.Fatal(err)
	}
	if res.App.Runtime != "node" {
		t.Fatalf("declared order must run node, recorded %q", res.App.Runtime)
	}
}

func TestADeployNamingAWorkerdSliceIsRefused(t *testing.T) {
	_, err := sliceDeploy(t, "workerd")
	if err == nil || !strings.Contains(err.Error(), "Cloudflare Workers") {
		t.Fatalf("a workerd slice cannot run on Bay, got %v", err)
	}
}
