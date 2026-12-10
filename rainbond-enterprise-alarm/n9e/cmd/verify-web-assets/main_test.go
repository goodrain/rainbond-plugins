package main

import (
	"bytes"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"testing/fstest"

	statikfs "github.com/rakyll/statik/fs"
)

func sourceTree(t *testing.T, files map[string]string) string {
	t.Helper()
	dir := t.TempDir()
	for name, content := range files {
		name = filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(name, []byte(content), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

func embeddedTree(files map[string]string) http.FileSystem {
	result := fstest.MapFS{}
	for name, content := range files {
		result[name] = &fstest.MapFile{Data: []byte(content), Mode: 0o644}
	}
	return http.FS(result)
}

func requireCategory(t *testing.T, err error, category string) {
	t.Helper()
	if err == nil || err.Error() != "web asset verification failed ["+category+"]" {
		t.Fatalf("expected fixed error category %s, got %v", category, err)
	}
}

func TestMatchingNestedResourcesAreServedWithMatchingHashes(t *testing.T) {
	files := map[string]string{
		"index.html":      "<html>current asset tree</html>",
		"assets/app.js":   "current javascript",
		"assets/app.css":  "",
		"docs/index.html": "nested index",
	}
	summary, err := verifyAssets(sourceTree(t, files), embeddedTree(files))
	if err != nil {
		t.Fatal(err)
	}
	if summary.Files != len(files) || summary.SHA256 == "" {
		t.Fatal("missing resource count or aggregate digest")
	}
}

func TestStaleMissingAndExtraResourcesAreRejected(t *testing.T) {
	source := map[string]string{"index.html": "current index", "assets/app.js": "current javascript"}
	for name, embedded := range map[string]map[string]string{
		"stale":   {"index.html": "old index", "assets/app.js": "current javascript"},
		"missing": {"index.html": "current index"},
		"extra":   {"index.html": "current index", "assets/app.js": "current javascript", "assets/old.js": "orphaned"},
	} {
		t.Run(name, func(t *testing.T) {
			_, err := verifyAssets(sourceTree(t, source), embeddedTree(embedded))
			requireCategory(t, err, "mismatch")
		})
	}
}

func TestSourceSymlinksAreRejected(t *testing.T) {
	source := sourceTree(t, map[string]string{"index.html": "index"})
	target := filepath.Join(t.TempDir(), "outside-fixture.js")
	if err := os.WriteFile(target, []byte("outside"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(source, "linked.js")); err != nil {
		t.Fatal(err)
	}
	_, err := verifyAssets(source, embeddedTree(map[string]string{"index.html": "index"}))
	requireCategory(t, err, "source")
}

type changingFS struct {
	http.FileSystem
	opens int
	fail  bool
}

func (f *changingFS) Open(name string) (http.File, error) {
	if name == "/assets/app.js" {
		f.opens++
		if f.opens > 1 {
			if f.fail {
				return nil, fs.ErrPermission
			}
			return embeddedTree(map[string]string{"assets/app.js": "different HTTP response"}).Open(name)
		}
	}
	return f.FileSystem.Open(name)
}

func TestHTTPStatusAndBodyAreVerifiedAfterEmbeddedTreeComparison(t *testing.T) {
	files := map[string]string{"index.html": "index", "assets/app.js": "javascript"}
	for _, fail := range []bool{false, true} {
		t.Run(map[bool]string{false: "body", true: "status"}[fail], func(t *testing.T) {
			embedded := &changingFS{FileSystem: embeddedTree(files), fail: fail}
			_, err := verifyAssets(sourceTree(t, files), embedded)
			requireCategory(t, err, "http")
			if embedded.opens < 2 {
				t.Fatal("HTTP handler did not reopen the verified asset")
			}
		})
	}
}

type unavailableFS struct{}

func (unavailableFS) Open(string) (http.File, error) { return nil, fs.ErrPermission }

func TestUnreadableEmbeddedTreeAndEmptySourceAreRejected(t *testing.T) {
	_, err := verifyAssets(sourceTree(t, map[string]string{"index.html": "index"}), unavailableFS{})
	requireCategory(t, err, "embedded")
	_, err = verifyAssets(t.TempDir(), embeddedTree(map[string]string{}))
	requireCategory(t, err, "source")
}

func TestRequiredDirectoryAndUnknownArgumentsDoNotOpenEmbeddedAssets(t *testing.T) {
	for _, args := range [][]string{nil, {"-dir", ""}, {"-unknown", "PRIVATE_ARGUMENT"}, {"-dir", "fixture", "extra"}} {
		var output, diagnostic bytes.Buffer
		status := run(args, &output, &diagnostic, func() (http.FileSystem, error) {
			t.Fatal("invalid arguments must not open an archive")
			return nil, nil
		})
		if status == 0 || output.Len() != 0 || diagnostic.String() != "web asset verification failed [arguments]\n" {
			t.Fatal("invalid arguments did not return the fixed diagnostic")
		}
	}
}

func TestCommandReportsOnlyCountAndDigest(t *testing.T) {
	files := map[string]string{"index.html": "PRIVATE_ASSET_CONTENT"}
	var output, diagnostic bytes.Buffer
	status := run([]string{"-dir", sourceTree(t, files)}, &output, &diagnostic, func() (http.FileSystem, error) {
		return embeddedTree(files), nil
	})
	if status != 0 || diagnostic.Len() != 0 || !strings.HasPrefix(output.String(), "verified web assets files=1 sha256=") {
		t.Fatal("verification did not report a resource count and digest")
	}
	if strings.Contains(output.String(), "PRIVATE_ASSET_CONTENT") {
		t.Fatal("asset content appeared in the output")
	}
}

func TestActualEmbeddedArchiveCannotPassForDifferentSource(t *testing.T) {
	embedded, err := statikfs.New()
	if err != nil {
		t.Fatal(err)
	}
	_, err = verifyAssets(sourceTree(t, map[string]string{"index.html": "new isolated fixture"}), embedded)
	requireCategory(t, err, "mismatch")
}
