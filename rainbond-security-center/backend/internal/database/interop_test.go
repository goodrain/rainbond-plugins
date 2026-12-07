package database

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"
)

// The ordinary run checks registry semantics with isolated fixtures. Supplying
// SECURITY_DATABASE_INTEROP_PACKAGE also exercises the exact delivery image with
// a real public bundle; it never connects to a Kubernetes cluster.
func TestOfflineRegistryInteroperability(t *testing.T) {
	root := t.TempDir()
	stage := filepath.Join(root, "bundles", "staging")
	os.MkdirAll(stage, 0700)
	var reader io.Reader = bytes.NewReader(testPackage(t))
	realPackage := os.Getenv("SECURITY_DATABASE_INTEROP_PACKAGE")
	if realPackage != "" {
		f, e := os.Open(realPackage)
		if e != nil {
			t.Fatal(e)
		}
		defer f.Close()
		reader = f
	}
	b, e := ReadPackage(context.Background(), reader, stage, DefaultLimits())
	if e != nil {
		t.Fatal(e)
	}
	target := filepath.Join(root, "bundles", b.ID)
	if e = os.Rename(stage, target); e != nil {
		t.Fatal(e)
	}
	b.Dir = target
	m, e := NewManager(root, nil)
	if e != nil {
		t.Fatal(e)
	}
	defer m.Close()
	server := httptest.NewUnstartedServer(m.RegistryHandler())
	if realPackage != "" {
		listener, e := net.Listen("tcp", "0.0.0.0:0")
		if e != nil {
			t.Fatal(e)
		}
		server.Listener.Close()
		server.Listener = listener
	}
	server.Start()
	defer server.Close()
	for _, kind := range kinds {
		resp, e := http.Get(server.URL + "/v2/security/" + b.ID + "/" + kind + "/manifests/" + strconv.Itoa(schemas[kind]))
		if e != nil {
			t.Fatal(e)
		}
		var manifest OCIManifest
		json.NewDecoder(resp.Body).Decode(&manifest)
		resp.Body.Close()
		if resp.StatusCode != 200 || manifest.Layers[0].Digest != b.Artifacts[kind].Layer.Digest {
			t.Fatal("manifest not preserved")
		}
	}
	if realPackage == "" {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	cache := t.TempDir()
	fixture := t.TempDir()
	os.WriteFile(filepath.Join(fixture, "deployment.yaml"), []byte("apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: verification\nspec:\n  template:\n    spec:\n      containers:\n      - name: app\n        image: example.invalid/app:1\n        securityContext:\n          privileged: true\n"), 0600)
	jar, err := os.Create(filepath.Join(fixture, "log4j-core-2.14.1.jar"))
	if err != nil {
		t.Fatal(err)
	}
	zipWriter := zip.NewWriter(jar)
	properties, err := zipWriter.Create("META-INF/maven/org.apache.logging.log4j/log4j-core/pom.properties")
	if err != nil {
		t.Fatal(err)
	}
	_, _ = properties.Write([]byte("groupId=org.apache.logging.log4j\nartifactId=log4j-core\nversion=2.14.1\n"))
	if err = zipWriter.Close(); err != nil {
		t.Fatal(err)
	}
	if err = jar.Close(); err != nil {
		t.Fatal(err)
	}
	image := "docker.m.daocloud.io/aquasec/trivy:0.71.1"
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	repo := "host.docker.internal:" + port + "/security/" + b.ID
	run := func(args ...string) []byte {
		t.Helper()
		base := dockerInteropArgs("-v", cache+":/cache", "-v", fixture+":/fixture:ro")
		if runtime.GOOS == "linux" {
			base = append(base, "--add-host", "host.docker.internal:host-gateway")
		}
		base = append(base, image)
		out, e := exec.CommandContext(ctx, "docker", append(base, args...)...).CombinedOutput()
		if e != nil {
			t.Fatalf("Trivy interoperability failed: %v\n%s", e, out)
		}
		return out
	}
	prepare := dockerInteropArgs("-v", cache+":/cache", "-e", "CACHE_DIR=/cache", "-e", "DATABASE_BUNDLE_ID="+b.ID, "-e", "DB_REPOSITORY="+repo+"/db:2", "-e", "NO_PROXY=*", "--entrypoint", "/bin/sh")
	if runtime.GOOS == "linux" {
		prepare = append(prepare, "--add-host", "host.docker.internal:host-gateway")
	}
	if output, err := exec.CommandContext(ctx, "docker", append(prepare, image, "-ec", prepareDatabaseScript)...).CombinedOutput(); err != nil {
		t.Fatalf("database initializer failed: %v %s", err, output)
	}
	warm := dockerInteropArgs("--network", "none", "-v", cache+":/cache", "-e", "CACHE_DIR=/cache", "-e", "DATABASE_BUNDLE_ID="+b.ID, "-e", "DB_REPOSITORY=unreachable.invalid/db:2", "--entrypoint", "/bin/sh", image, "-ec", prepareDatabaseScript)
	if output, err := exec.CommandContext(ctx, "docker", warm...).CombinedOutput(); err != nil {
		t.Fatalf("warm restart tried to download the database: %v %s", err, output)
	}
	run("image", "--quiet", "--cache-dir", "/cache", "--insecure", "--download-java-db-only", "--java-db-repository", repo+"/java-db:1")
	run("config", "--quiet", "--cache-dir", "/cache", "--insecure", "--skip-version-check", "--disable-telemetry", "--checks-bundle-repository", repo+"/checks:2", "/fixture")
	raw, e := os.ReadFile(filepath.Join(cache, "policy", "metadata.json"))
	if e != nil {
		t.Fatal("checks were not loaded from imported OCI bundle:", e)
	}
	var policy struct{ Digest string }
	json.Unmarshal(raw, &policy)
	if policy.Digest != b.Artifacts["checks"].ManifestDigest {
		t.Fatal("unexpected checks fallback")
	}
	// Scan a metadata-only JAR fixture without executing it or allowing network.
	offline := exec.CommandContext(ctx, "docker", dockerInteropArgs("--network", "none", "-v", cache+":/cache", "-v", fixture+":/fixture:ro", image, "rootfs", "--quiet", "--cache-dir", "/cache", "--offline-scan", "--skip-db-update", "--skip-java-db-update", "--skip-check-update", "--skip-version-check", "--disable-telemetry", "--format", "json", "/fixture")...)
	if report, err := offline.CombinedOutput(); err != nil || !bytes.Contains(report, []byte("CVE-2021-44228")) {
		t.Fatalf("offline Java vulnerability matching failed: %v %s", err, report)
	}
	sqlite := exec.CommandContext(ctx, "python3", "-c", "import sqlite3,sys; c=sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True); assert c.execute(\"select count(*) from sqlite_master where name in ('artifacts','indices')\").fetchone()[0]==2", filepath.Join(cache, "java-db", "trivy-java.db"))
	if out, e := sqlite.CombinedOutput(); e != nil {
		t.Fatalf("Java DB not readable: %v %s", e, out)
	}
	start := exec.CommandContext(ctx, "docker", dockerInteropArgs("-d", "--network", "none", "-v", cache+":/cache", image, "server", "--cache-dir", "/cache", "--skip-db-update", "--listen", "0.0.0.0:4954")...)
	out, e := start.CombinedOutput()
	if e != nil {
		t.Fatalf("offline server start: %v %s", e, out)
	}
	id := strings.TrimSpace(string(out))
	defer exec.Command("docker", "stop", "-t", "3", id).Run()
	loaded := false
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
		raw, e := exec.CommandContext(ctx, "docker", "exec", id, "wget", "-qO-", "http://127.0.0.1:4954/version").Output()
		if e == nil {
			var version struct {
				Version         string
				VulnerabilityDB Metadata
			}
			if json.Unmarshal(raw, &version) == nil && version.Version == ScannerVersion && version.VulnerabilityDB.UpdatedAt.Equal(b.Artifacts["db"].UpdatedAt) {
				loaded = true
				break
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	if !loaded {
		t.Fatal("offline server did not load the imported database")
	}
	t.Logf("Real Trivy %s loaded main DB offline; Java SQLite and checks digest verified", ScannerVersion)
}

// Linux bind mounts preserve container ownership. Match the test process so
// Trivy's private cache directories remain accessible to TempDir cleanup.
// This changes test containers only; no host chmod/chown or product permissions.
func dockerInteropArgs(args ...string) []string {
	user := strconv.Itoa(os.Getuid()) + ":" + strconv.Itoa(os.Getgid())
	return append([]string{"run", "--rm", "--user", user, "-e", "HOME=/tmp"}, args...)
}
