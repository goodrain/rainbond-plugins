package database

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

// A cold target has no Active/state/cache from another customer. Only the
// validated Pending bundle is served, and the installation recipe seeds a new
// persistent directory before the first Server is allowed to start.
func TestOfflineRegistryInteroperabilityColdFirstInstall(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	root := t.TempDir()
	stage := filepath.Join(root, "bundles", "stage")
	os.MkdirAll(stage, 0700)
	var reader io.Reader = bytes.NewReader(testPackage(t))
	real := os.Getenv("SECURITY_DATABASE_INTEROP_PACKAGE")
	if real != "" {
		file, err := os.Open(real)
		if err != nil {
			t.Fatal(err)
		}
		defer file.Close()
		reader = file
	}
	bundle, err := ReadPackage(ctx, reader, stage, DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	target := filepath.Join(root, "bundles", bundle.ID)
	if err = os.Rename(stage, target); err != nil {
		t.Fatal(err)
	}
	bundle.Dir = target
	manager, err := NewManager(root, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer manager.Close()
	manager.state.Phase = "ready"
	manager.state.Pending = bundle
	server := httptest.NewUnstartedServer(manager.RegistryHandler())
	if real != "" {
		listener, err := net.Listen("tcp", "0.0.0.0:0")
		if err != nil {
			t.Fatal(err)
		}
		server.Listener.Close()
		server.Listener = listener
	}
	server.Start()
	defer server.Close()
	_, port, _ := net.SplitHostPort(server.Listener.Addr().String())
	host := "host.docker.internal:" + port
	image := "docker.m.daocloud.io/aquasec/trivy:0.71.1"
	stateful := map[string]interface{}{
		"kind": "StatefulSet", "metadata": map[string]interface{}{"name": "trivy-server", "namespace": "cold-target"},
		"spec": map[string]interface{}{
			"replicas": 0,
			"template": map[string]interface{}{"spec": map[string]interface{}{
				"containers": []interface{}{map[string]interface{}{"name": "trivy-server", "image": image, "volumeMounts": []interface{}{map[string]interface{}{"name": "trivy-cache", "mountPath": "/home/scanner/.cache/trivy"}}}},
				"volumes":    []interface{}{map[string]interface{}{"name": "trivy-cache", "persistentVolumeClaim": map[string]interface{}{"claimName": "trivy-cache-trivy-server-0"}}},
			}},
			"volumeClaimTemplates": []interface{}{map[string]interface{}{"metadata": map[string]interface{}{"name": "trivy-cache"}, "spec": map[string]interface{}{"accessModes": []string{"ReadWriteOnce"}, "resources": map[string]interface{}{"requests": map[string]string{"storage": "15Gi"}}}}},
		},
	}
	work := t.TempDir()
	stsFile := filepath.Join(work, "sts.json")
	data, _ := json.Marshal(stateful)
	os.WriteFile(stsFile, data, 0600)
	stateFile := filepath.Join(work, "pending.json")
	data, _ = json.Marshal(manager.State())
	os.WriteFile(stateFile, data, 0600)
	script := filepath.Join("..", "..", "..", "deploy", "trivy-operator", "render-first-install.py")
	rendered := filepath.Join(work, "rendered")
	command := exec.CommandContext(ctx, "python3", script, "--statefulset", stsFile, "--pending-state", stateFile, "--registry-host", host, "--output-directory", rendered, "--confirm-no-old-library")
	if output, err := command.CombinedOutput(); err != nil {
		t.Fatalf("render: %v %s", err, output)
	}
	var job batchv1.Job
	data, err = os.ReadFile(filepath.Join(rendered, "first-library-job.json"))
	if err != nil {
		t.Fatal(err)
	}
	if err = json.Unmarshal(data, &job); err != nil {
		t.Fatal(err)
	}
	container := job.Spec.Template.Spec.Containers[0]
	container.Args = []string{firstInstallDatabaseScript}
	container.Env = []corev1.EnvVar{{Name: "CACHE_DIR", Value: "/cache/bootstrap"}, {Name: "DATABASE_BUNDLE_ID", Value: bundle.ID}, {Name: "DB_REPOSITORY", Value: host + "/security/" + bundle.ID + "/db:2"}, {Name: "NO_PROXY", Value: "*"}}
	if manager.State().Active != nil || len(container.Args) != 1 || job.Spec.Template.Spec.AutomountServiceAccountToken == nil || *job.Spec.Template.Spec.AutomountServiceAccountToken {
		t.Fatal("first install inherited active state or cluster credentials")
	}
	if real == "" {
		assertProductFirstInstall(t, manager, bundle, loadedVersion{Version: ScannerVersion, VulnerabilityDB: Metadata{Version: 2, UpdatedAt: bundle.Artifacts["db"].UpdatedAt}})
		return
	}
	cache := t.TempDir()
	runJob := func(parent, repo string) ([]byte, error) {
		args := dockerInteropArgs("-v", parent+":/cache", "--entrypoint", "/bin/sh")
		if runtime.GOOS == "linux" {
			args = append(args, "--add-host", "host.docker.internal:host-gateway")
		}
		for _, env := range container.Env {
			value := env.Value
			if env.Name == "DB_REPOSITORY" && repo != "" {
				value = repo
			}
			args = append(args, "-e", env.Name+"="+value)
		}
		return exec.CommandContext(ctx, "docker", append(args, image, "-ec", container.Args[0])...).CombinedOutput()
	}
	if output, err := runJob(cache, ""); err != nil {
		t.Fatalf("cold seed: %v %s", err, output)
	}
	receipt, err := os.ReadFile(filepath.Join(cache, "bootstrap", ".first-install-bundle"))
	if err != nil || strings.TrimSpace(string(receipt)) != bundle.ID {
		t.Fatal("first-install receipt missing")
	}
	before, _, err := fileDigest(filepath.Join(cache, "bootstrap", "db", "trivy.db"))
	if err != nil {
		t.Fatal(err)
	}
	if output, err := runJob(cache, ""); err != nil {
		t.Fatalf("same-bundle restart could not reuse the verified first library: %v %s", err, output)
	}
	container.Env[1].Value = strings.Repeat("b", 64)
	if _, err = runJob(cache, ""); err == nil {
		t.Fatal("different first bundle overwrote existing library")
	}
	container.Env[1].Value = bundle.ID
	after, _, err := fileDigest(filepath.Join(cache, "bootstrap", "db", "trivy.db"))
	if err != nil || before != after {
		t.Fatal("first-library reuse/refusal changed the existing database")
	}
	failedCache := t.TempDir()
	if _, err = runJob(failedCache, host+"/v2/missing/database:2"); err == nil {
		t.Fatal("missing first package unexpectedly succeeded")
	}
	if _, err = os.Stat(filepath.Join(failedCache, "bootstrap")); !os.IsNotExist(err) {
		t.Fatal("failed first install promoted a partial library")
	}
	start := exec.CommandContext(ctx, "docker", dockerInteropArgs("-d", "--network", "none", "-v", cache+":/cache", image, "server", "--cache-dir", "/cache/bootstrap", "--skip-db-update", "--listen", "0.0.0.0:4954")...)
	output, err := start.CombinedOutput()
	if err != nil {
		t.Fatalf("offline first server: %v %s", err, output)
	}
	id := strings.TrimSpace(string(output))
	defer exec.Command("docker", "stop", "-t", "3", id).Run()
	healthy := false
	var firstVersion loadedVersion
	for deadline := time.Now().Add(15 * time.Second); time.Now().Before(deadline); {
		output, err := exec.CommandContext(ctx, "docker", "exec", id, "wget", "-qO-", "http://127.0.0.1:4954/version").Output()
		if err == nil {
			var info loadedVersion
			if json.Unmarshal(output, &info) == nil && info.Version == ScannerVersion && info.VulnerabilityDB.Version == 2 && info.VulnerabilityDB.UpdatedAt.Equal(bundle.Artifacts["db"].UpdatedAt) {
				firstVersion = info
				healthy = true
				break
			}
		}
		time.Sleep(200 * time.Millisecond)
	}
	if !healthy {
		t.Fatal("first server did not load the seeded real database without network")
	}
	if manager.State().Active != nil {
		t.Fatal("seeding falsely claimed a managed update or old-library rollback")
	}
	assertProductFirstInstall(t, manager, bundle, firstVersion)
	t.Log("Cold empty cache + Pending package + trusted seed Job produced a healthy offline Server; same-bundle reuse/different-bundle refusal/missing-package failure preserved data without claiming rollback")
}

// Physical seeding and /version are real with the optional package; controller
// transitions are simulated by coldFixture while production Initialize verifies
// both workload statuses, owned Pod and the supplied actual Server version.
func assertProductFirstInstall(t *testing.T, manager *Manager, bundle *Bundle, actual loadedVersion) {
	t.Helper()
	f := coldFixture(t)
	f.a.JournalDir = manager.root
	f.bundle = bundle
	f.a.ReadVersion = func(context.Context) (loadedVersion, error) { return actual, nil }
	manager.activator = f.a
	if !manager.Status(context.Background()).FirstInstallAvailable {
		t.Fatal("product did not expose first initialization")
	}
	if err := manager.Initialize(); err != nil {
		t.Fatal(err)
	}
	state := waitState(t, manager, "succeeded")
	if state.Active == nil || state.Active.ID != bundle.ID || state.Previous != nil || state.Pending != nil || state.ActiveOperationID == "" {
		t.Fatal("product first initialization was not committed")
	}
	cfg, _ := f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	policies, _ := f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
	if cfg.Data["trivy.javaDbRepository"] != "plugin:8080/security/"+bundle.ID+"/java-db:1" || policies.Data["policies.bundle.oci.ref"] != "plugin:8080/security/"+bundle.ID+"/checks:2" {
		t.Fatal("first-init package references diverged")
	}
}
