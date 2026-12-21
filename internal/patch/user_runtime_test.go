package patch

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"regexp"
	"sort"
	"strings"
	"testing"
)

type runtimeTree struct {
	Files map[string]string `json:"files"`
	Dirs  []string          `json:"dirs"`
}

type runtimeNodeResult struct {
	OK             bool            `json:"ok"`
	Message        string          `json:"message"`
	Result         *runtimeNodeOut `json:"result"`
	Logs           []string        `json:"logs"`
	Snapshot       runtimeTree     `json:"snapshot"`
	SourceSnapshot runtimeTree     `json:"sourceSnapshot"`
	Helpers        []runtimeHelper `json:"helpers"`
}

type runtimeNodeOut struct {
	Root         string  `json:"root"`
	ExtensionDir string  `json:"extensionDir"`
	RuntimeDir   string  `json:"runtimeDir"`
	Version      *string `json:"version"`
}

type runtimeHelper struct {
	Name string `json:"name"`
	B64  string `json:"b64"`
}

func runtimeSnapshot(t *testing.T, root string) runtimeTree {
	t.Helper()
	out := runtimeTree{Files: map[string]string{}, Dirs: []string{}}
	if _, err := os.Stat(root); os.IsNotExist(err) {
		return out
	}
	walkRoot := root
	if resolved, err := filepath.EvalSymlinks(root); err == nil {
		walkRoot = resolved
	}
	err := filepath.WalkDir(walkRoot, func(p string, entry os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if p == walkRoot {
			return nil
		}
		rel, err := filepath.Rel(walkRoot, p)
		if err != nil {
			return err
		}
		rel = filepath.ToSlash(rel)
		if entry.Type()&os.ModeSymlink != 0 {
			return nil
		}
		if entry.IsDir() {
			out.Dirs = append(out.Dirs, rel)
			return nil
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		out.Files[rel] = base64.StdEncoding.EncodeToString(data)
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	sort.Strings(out.Dirs)
	return out
}

func writeRuntimeFixtureFile(t *testing.T, path, content string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}

func buildRuntimeSource(t *testing.T, source string, omit string) {
	t.Helper()
	files := map[string]string{
		"manifest.json":                       `{"version":"1.0.0"}`,
		"manifest_electron.json":              `{"version":"1.2.3"}`,
		"background.js":                       "// background\n",
		"bg-components/update-check.js":       "// update check\n",
		"content-components/settings_card.js": "// settings card\n",
		"lib/helper.js":                       "// library\n",
		"wrapper-runtime.js":                  "// wrapper release\n",
		"ccu-update.js":                       "// updater release\n",
		"extra.js":                            "// extra file\n",
		"desktop-injector.js":                 "// deliberately ignored during extension copy\n",
		".DS_Store":                           "junk",
		"bg-components/.DS_Store":             "nested junk",
		"bg-components/._update-check.js":     "resource fork junk",
	}
	for name, content := range files {
		if name == omit {
			continue
		}
		writeRuntimeFixtureFile(t, filepath.Join(source, filepath.FromSlash(name)), content)
	}
}

func buildRuntimeAgent(t *testing.T, agent string) {
	t.Helper()
	writeRuntimeFixtureFile(t, filepath.Join(agent, "wrapper-runtime.js"), "// heal wrapper\n")
	writeRuntimeFixtureFile(t, filepath.Join(agent, "ccu-update.js"), "// heal updater\n")
}

const userRuntimeNodeScript = `
const fs = require('fs');
const path = require('path');
const injector = require(process.argv[1] + '/desktop-injector.js');
const cfg = JSON.parse(process.argv[2]);
function snapshot(root) {
  const files = {};
  const dirs = [];
  if (!fs.existsSync(root)) return { files, dirs };
  function walk(dir, rel) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const childRel = rel ? rel + '/' + entry.name : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        dirs.push(childRel);
        walk(full, childRel);
      } else if (entry.isFile()) {
        files[childRel] = fs.readFileSync(full).toString('base64');
      }
    }
  }
  walk(root, '');
  dirs.sort();
  return { files, dirs };
}
const logs = [];
const originalLog = console.log;
console.log = (...args) => logs.push(args.map(String).join(' '));
let out;
try {
  if (cfg.action === 'helpers') {
    const helpers = injector.readHealRuntimeHelpers(cfg.agent).map(h => ({
      name: h.name,
      b64: Buffer.from(h.bytes).toString('base64')
    }));
    out = { ok: true, helpers, logs, snapshot: snapshot(cfg.root), sourceSnapshot: snapshot(cfg.source) };
  } else {
    const options = { root: cfg.root };
    if (cfg.action === 'install-heal') options.healHelpers = injector.readHealRuntimeHelpers(cfg.agent);
    const result = injector.installUserRuntime(cfg.source, options);
    out = { ok: true, result, logs, snapshot: snapshot(cfg.root), sourceSnapshot: snapshot(cfg.source) };
  }
} catch (error) {
  out = { ok: false, message: error.message, logs, snapshot: snapshot(cfg.root), sourceSnapshot: snapshot(cfg.source) };
}
console.log = originalLog;
process.stdout.write(JSON.stringify(out));
`

func nodeUserRuntime(t *testing.T, repo string, cfg map[string]string) runtimeNodeResult {
	t.Helper()
	rawCfg, err := json.Marshal(cfg)
	if err != nil {
		t.Fatal(err)
	}
	tmp := t.TempDir()
	cmd := exec.Command("node", "-e", userRuntimeNodeScript, repo, string(rawCfg))
	cmd.Env = append(os.Environ(),
		"HOME="+tmp, "USERPROFILE="+tmp,
		"TMPDIR="+tmp, "TMP="+tmp, "TEMP="+tmp,
		"NODE_NO_WARNINGS=1",
	)
	raw, err := cmd.Output()
	if err != nil {
		if exitErr, ok := err.(*exec.ExitError); ok {
			t.Fatalf("node user runtime oracle failed: %v\n%s", err, exitErr.Stderr)
		}
		t.Skipf("node oracle unavailable: %v", err)
	}
	var out runtimeNodeResult
	if err := json.Unmarshal(raw, &out); err != nil {
		t.Fatalf("parse node output: %v\n%s", err, raw)
	}
	return out
}

var updatedAtPattern = regexp.MustCompile(`"updatedAt":\s*"[^"]*"`)

func normalizeRuntimeState(t *testing.T, tree runtimeTree) runtimeTree {
	t.Helper()
	out := runtimeTree{Files: map[string]string{}, Dirs: append([]string{}, tree.Dirs...)}
	for name, encoded := range tree.Files {
		if name == "state.json" {
			data, err := base64.StdEncoding.DecodeString(encoded)
			if err != nil {
				t.Fatal(err)
			}
			var parsed map[string]any
			if err := json.Unmarshal(data, &parsed); err != nil {
				t.Fatalf("state.json invalid: %v\n%s", err, data)
			}
			updated, ok := parsed["updatedAt"].(string)
			if !ok || !regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$`).MatchString(updated) {
				t.Fatalf("unexpected updatedAt in state.json: %v", parsed["updatedAt"])
			}
			normalized := updatedAtPattern.ReplaceAllString(string(data), `"updatedAt": "<timestamp>"`)
			encoded = base64.StdEncoding.EncodeToString([]byte(normalized))
		}
		out.Files[name] = encoded
	}
	return out
}

func compareRuntimeTrees(t *testing.T, label string, goTree, nodeTree runtimeTree) {
	t.Helper()
	goNorm := normalizeRuntimeState(t, goTree)
	nodeNorm := normalizeRuntimeState(t, nodeTree)
	if !reflect.DeepEqual(goNorm, nodeNorm) {
		t.Fatalf("%s tree mismatch\nGO=%+v\nNODE=%+v", label, goNorm, nodeNorm)
	}
}

func runUserRuntimeScenario(t *testing.T, base string, scenario string) {
	t.Helper()
	repo, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	root := filepath.Join(base, "root")
	source := filepath.Join(base, "source")
	agent := filepath.Join(base, "agent")

	setup := func() string {
		if err := os.RemoveAll(base); err != nil {
			t.Fatal(err)
		}
		var actualSource string
		switch scenario {
		case "fresh":
			buildRuntimeSource(t, source, "")
			actualSource = source
		case "fresh-clean-junk":
			buildRuntimeSource(t, source, "")
			actualSource = source
		case "replace-existing":
			buildRuntimeSource(t, source, "")
			writeRuntimeFixtureFile(t, filepath.Join(root, "extension", "manifest.json"), `{"version":"1.0.0"}`)
			writeRuntimeFixtureFile(t, filepath.Join(root, "extension", "obsolete.js"), "// previous release\n")
			writeRuntimeFixtureFile(t, filepath.Join(root, "extension", ".DS_Store"), "old junk")
			writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "old-runtime.js"), "old runtime\n")
			writeRuntimeFixtureFile(t, filepath.Join(root, "state.json"), `{"version":"1.0.0","pendingRestart":false,"keep":"yes"}`)
			actualSource = source
		case "same-payload":
			ext := filepath.Join(root, "extension")
			buildRuntimeSource(t, ext, "")
			writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "old-sentinel.js"), "keep runtime\n")
			buildRuntimeAgent(t, agent)
			actualSource = ext
		case "same-payload-alias":
			ext := filepath.Join(root, "extension")
			buildRuntimeSource(t, ext, "")
			writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "old-sentinel.js"), "keep runtime\n")
			buildRuntimeAgent(t, agent)
			alias := filepath.Join(base, "alias")
			if err := os.Symlink(ext, alias); err != nil {
				t.Fatal(err)
			}
			actualSource = alias
		case "same-payload-heal":
			ext := filepath.Join(root, "extension")
			buildRuntimeSource(t, ext, "")
			writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "old-sentinel.js"), "keep runtime\n")
			writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "wrapper-runtime.js"), "stale wrapper\n")
			buildRuntimeAgent(t, agent)
			actualSource = ext
		case "missing-helper":
			buildRuntimeSource(t, source, "ccu-update.js")
			actualSource = source
		case "null-version":
			writeRuntimeFixtureFile(t, filepath.Join(source, "manifest_electron.json"), `{"name":"fixture"}`)
			writeRuntimeFixtureFile(t, filepath.Join(source, "background.js"), "// bg\n")
			writeRuntimeFixtureFile(t, filepath.Join(source, "bg-components", "update-check.js"), "// uc\n")
			writeRuntimeFixtureFile(t, filepath.Join(source, "content-components", "settings_card.js"), "// sc\n")
			writeRuntimeFixtureFile(t, filepath.Join(source, "wrapper-runtime.js"), "// wrapper\n")
			writeRuntimeFixtureFile(t, filepath.Join(source, "ccu-update.js"), "// updater\n")
			actualSource = source
		default:
			t.Fatalf("unknown scenario %s", scenario)
		}
		if scenario != "same-payload" && scenario != "same-payload-alias" && scenario != "same-payload-heal" {
			if _, err := os.Stat(agent); os.IsNotExist(err) {
				buildRuntimeAgent(t, agent)
			}
		}
		return actualSource
	}

	makeCfg := func() map[string]string {
		actualSource := setup()
		action := "install"
		if scenario == "same-payload-heal" {
			action = "install-heal"
		}
		return map[string]string{
			"root":   root,
			"source": actualSource,
			"agent":  agent,
			"action": action,
		}
	}

	cfg := makeCfg()
	ref := nodeUserRuntime(t, repo, cfg)

	// Recreate the identical fixture and run the Go port on the same paths.
	goSource := setup()
	logs := []string{}
	captureLog := func(line string) { logs = append(logs, line) }
	var goResult *UserRuntimeResult
	var goErr error
	switch scenario {
	case "same-payload-heal":
		helpers, err := ReadHealRuntimeHelpers(agent)
		if err != nil {
			t.Fatal(err)
		}
		goResult, goErr = InstallUserRuntime(goSource, UserRuntimeOptions{Root: root, HealHelpers: helpers, Log: captureLog})
	default:
		goResult, goErr = InstallUserRuntime(goSource, UserRuntimeOptions{Root: root, Log: captureLog})
	}
	if ref.OK != (goErr == nil) {
		t.Fatalf("ok mismatch: GO err=%v NODE ok=%v msg=%q", goErr, ref.OK, ref.Message)
	}
	if !ref.OK {
		if goErr.Error() != ref.Message {
			t.Fatalf("error mismatch: GO=%q NODE=%q", goErr.Error(), ref.Message)
		}
	}
	normalizeLogs := func(lines []string) []string {
		out := make([]string, len(lines))
		tmpName := regexp.MustCompile(`installer-[A-Za-z0-9]+`)
		for i, line := range lines {
			out[i] = tmpName.ReplaceAllString(line, "installer-<tmp>")
		}
		return out
	}
	if gotLogs, wantLogs := normalizeLogs(logs), normalizeLogs(ref.Logs); !reflect.DeepEqual(gotLogs, wantLogs) {
		t.Fatalf("logs mismatch: GO=%v NODE=%v", gotLogs, wantLogs)
	}
	goTree := runtimeSnapshot(t, root)
	compareRuntimeTrees(t, "root", goTree, ref.Snapshot)
	goSourceTree := runtimeSnapshot(t, goSource)
	compareRuntimeTrees(t, "source", goSourceTree, ref.SourceSnapshot)
	if ref.OK {
		if goResult == nil || ref.Result == nil {
			t.Fatalf("missing result: GO=%+v NODE=%+v", goResult, ref.Result)
		}
		if goResult.Root != ref.Result.Root || goResult.ExtensionDir != ref.Result.ExtensionDir || goResult.RuntimeDir != ref.Result.RuntimeDir {
			t.Fatalf("result paths mismatch: GO=%+v NODE=%+v", goResult, ref.Result)
		}
		nodeVersion := ""
		if ref.Result.Version != nil {
			nodeVersion = *ref.Result.Version
		}
		if goResult.Version != nodeVersion {
			t.Fatalf("version mismatch: GO=%q NODE=%q", goResult.Version, nodeVersion)
		}
	}
}

func TestReadHealRuntimeHelpersParity(t *testing.T) {
	repo, err := filepath.Abs("../..")
	if err != nil {
		t.Fatal(err)
	}
	base := t.TempDir()
	agent := filepath.Join(base, "agent")
	buildRuntimeAgent(t, agent)
	ref := nodeUserRuntime(t, repo, map[string]string{
		"root":   filepath.Join(base, "root"),
		"source": filepath.Join(base, "source"),
		"agent":  agent,
		"action": "helpers",
	})
	if !ref.OK {
		t.Fatalf("node helpers failed: %s", ref.Message)
	}
	helpers, err := ReadHealRuntimeHelpers(agent)
	if err != nil {
		t.Fatal(err)
	}
	if len(helpers) != len(ref.Helpers) {
		t.Fatalf("helper count: GO=%d NODE=%d", len(helpers), len(ref.Helpers))
	}
	for i, helper := range helpers {
		refHelper := ref.Helpers[i]
		if helper.Name != refHelper.Name {
			t.Fatalf("helper %d name: GO=%q NODE=%q", i, helper.Name, refHelper.Name)
		}
		if base64.StdEncoding.EncodeToString(helper.Bytes) != refHelper.B64 {
			t.Fatalf("helper %s bytes mismatch", helper.Name)
		}
	}
	// Missing helper: both fail and mention the missing filename.
	if err := os.Remove(filepath.Join(agent, "ccu-update.js")); err != nil {
		t.Fatal(err)
	}
	if _, err := ReadHealRuntimeHelpers(agent); err == nil || !strings.Contains(err.Error(), "ccu-update.js") {
		t.Fatalf("expected missing helper error, got %v", err)
	}
}

func TestInstallUserRuntimeParity(t *testing.T) {
	scenarios := []string{
		"fresh",
		"replace-existing",
		"same-payload",
		"same-payload-alias",
		"same-payload-heal",
		"missing-helper",
		"null-version",
	}
	for _, scenario := range scenarios {
		t.Run(scenario, func(t *testing.T) {
			base := filepath.Join(t.TempDir(), "fixture")
			runUserRuntimeScenario(t, base, scenario)
		})
	}
}

func TestUserRuntimeSamePayloadDoesNotMutateInstalledExtension(t *testing.T) {
	base := t.TempDir()
	root := filepath.Join(base, "root")
	ext := filepath.Join(root, "extension")
	buildRuntimeSource(t, ext, "")
	before := runtimeSnapshot(t, ext)
	writeRuntimeFixtureFile(t, filepath.Join(root, "runtime", "sentinel.txt"), "keep")
	agent := filepath.Join(base, "agent")
	buildRuntimeAgent(t, agent)
	helpers, err := ReadHealRuntimeHelpers(agent)
	if err != nil {
		t.Fatal(err)
	}
	for _, source := range []string{ext, symlinkAlias(t, base, ext)} {
		if _, err := InstallUserRuntime(source, UserRuntimeOptions{Root: root}); err != nil {
			t.Fatal(err)
		}
		if _, err := InstallUserRuntime(source, UserRuntimeOptions{Root: root, HealHelpers: helpers}); err != nil {
			t.Fatal(err)
		}
	}
	after := runtimeSnapshot(t, ext)
	compareRuntimeTrees(t, "installed extension", after, before)
	for _, name := range []string{"wrapper-runtime.js", "ccu-update.js"} {
		data, err := os.ReadFile(filepath.Join(root, "runtime", name))
		if err != nil {
			t.Fatal(err)
		}
		agentData, err := os.ReadFile(filepath.Join(agent, name))
		if err != nil {
			t.Fatal(err)
		}
		if string(data) != string(agentData) {
			t.Fatalf("runtime helper %s was not copied from heal agent", name)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "extension.old")); !os.IsNotExist(err) {
		t.Fatalf("self-copy must not create extension.old")
	}
	if _, err := os.Stat(filepath.Join(root, "extension.new")); !os.IsNotExist(err) {
		t.Fatalf("self-copy must not create extension.new")
	}
}

func symlinkAlias(t *testing.T, base, target string) string {
	t.Helper()
	alias := filepath.Join(base, "alias-"+filepath.Base(target))
	if err := os.Symlink(target, alias); err != nil {
		t.Fatal(err)
	}
	return alias
}
