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

	appsv1 "k8s.io/api/apps/v1"
	batchv1 "k8s.io/api/batch/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes/fake"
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
	if manager.State().Active != nil || len(container.Args) != 1 || job.Spec.Template.Spec.AutomountServiceAccountToken == nil || *job.Spec.Template.Spec.AutomountServiceAccountToken {
		t.Fatal("first install inherited active state or cluster credentials")
	}
	if real == "" {
		assertFirstInstallApplyTakeover(t, manager, stateful, loadedVersion{Version: ScannerVersion, VulnerabilityDB: Metadata{Version: 2, UpdatedAt: bundle.Artifacts["db"].UpdatedAt}})
		return
	}
	cache := t.TempDir()
	runJob := func(parent, repo string) ([]byte, error) {
		args := []string{"run", "--rm", "-v", parent + ":/cache", "--entrypoint", "/bin/sh"}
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
	if _, err = runJob(cache, ""); err == nil {
		t.Fatal("first install overwrote a pre-existing library")
	}
	after, _, err := fileDigest(filepath.Join(cache, "bootstrap", "db", "trivy.db"))
	if err != nil || before != after {
		t.Fatal("refused reinitialization changed the existing database")
	}
	failedCache := t.TempDir()
	if _, err = runJob(failedCache, host+"/v2/missing/database:2"); err == nil {
		t.Fatal("missing first package unexpectedly succeeded")
	}
	if _, err = os.Stat(filepath.Join(failedCache, "bootstrap")); !os.IsNotExist(err) {
		t.Fatal("failed first install promoted a partial library")
	}
	start := exec.CommandContext(ctx, "docker", "run", "-d", "--rm", "--network", "none", "-v", cache+":/cache", image, "server", "--cache-dir", "/cache/bootstrap", "--skip-db-update", "--listen", "0.0.0.0:4954")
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
	assertFirstInstallApplyTakeover(t, manager, stateful, firstVersion)
	t.Log("Cold empty cache + Pending package + trusted seed Job produced a healthy offline Server; overwrite/missing-package failures preserved data and never claimed rollback")
}

// The physical seed/version above is real when a real bundle is supplied. The
// Kubernetes executor is deliberately simulated here to verify that the exact
// renderer-accepted target declaration passes the production snapshot/Apply
// contract and records a genuine seeded baseline before takeover.
func assertFirstInstallApplyTakeover(t *testing.T, manager *Manager, declaration map[string]interface{}, initial loadedVersion) {
	t.Helper()
	pending := manager.State().Pending
	if pending == nil || manager.State().Active != nil {
		t.Fatal("takeover requires a pending first package without prior Active")
	}
	data, _ := json.Marshal(declaration)
	var sts appsv1.StatefulSet
	if err := json.Unmarshal(data, &sts); err != nil {
		t.Fatal(err)
	}
	one, zero := int32(1), int32(0)
	sts.UID = "first-install-controller"
	sts.Generation = 1
	sts.Spec.Replicas = &one
	sts.Status = statefulStatus()
	// Exactly the documented post-seed step, not an invented source Active slot.
	sts.Spec.Template.Spec.Containers[0].Env = []corev1.EnvVar{{Name: "TRIVY_CACHE_DIR", Value: "/home/scanner/.cache/trivy/bootstrap"}, {Name: "TRIVY_SKIP_DB_UPDATE", Value: "true"}}
	ns := sts.Namespace
	client := fake.NewSimpleClientset(&sts, &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator", Namespace: ns, Generation: 1}, Spec: appsv1.DeploymentSpec{Replicas: &zero}, Status: appsv1.DeploymentStatus{ObservedGeneration: 1}}, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator-trivy-config", Namespace: ns}}, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator", Namespace: ns}})
	activator := NewKubeActivator(client, ns, "security.cold-backend.svc:8080", "http://trivy-service."+ns+":4954", manager.root)
	activator.ReadVersion = func(context.Context) (loadedVersion, error) { return initial, nil }
	activator.Verify = func(_ context.Context, b *Bundle) error {
		current, err := client.AppsV1().StatefulSets(ns).Get(context.Background(), "trivy-server", metav1.GetOptions{})
		if err != nil {
			return err
		}
		if len(current.Spec.Template.Spec.InitContainers) != 1 || current.Spec.Template.Spec.Volumes[0].PersistentVolumeClaim == nil || current.Spec.Template.Spec.Volumes[0].PersistentVolumeClaim.ClaimName != "trivy-cache-trivy-server-0" {
			t.Error("first initialized claim was not kept during takeover")
		}
		raw, err := os.ReadFile(filepath.Join(manager.root, "activation.json"))
		if err != nil {
			return err
		}
		var checkpoint activationSnapshot
		if err = json.Unmarshal(raw, &checkpoint); err != nil {
			return err
		}
		if !checkpoint.HadDatabase || checkpoint.OperationID == "" || !checkpoint.OldVersion.VulnerabilityDB.UpdatedAt.Equal(initial.VulnerabilityDB.UpdatedAt) {
			t.Error("takeover did not checkpoint the actual first healthy library")
		}
		return nil
	}
	manager.activator = activator
	if err := manager.Apply(); err != nil {
		t.Fatal("renderer-accepted cold target could not enter normal Apply:", err)
	}
	active := waitState(t, manager, "succeeded")
	if active.Active == nil || active.Active.ID != pending.ID || active.ActiveOperationID == "" || active.Pending != nil {
		t.Fatal("first healthy library was not adopted into normal management")
	}
	cfg, _ := client.CoreV1().ConfigMaps(ns).Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	policies, _ := client.CoreV1().ConfigMaps(ns).Get(context.Background(), "trivy-operator", metav1.GetOptions{})
	prefix := "security.cold-backend.svc:8080/security/" + pending.ID
	if cfg.Data["trivy.javaDbRepository"] != prefix+"/java-db:1" || policies.Data["policies.bundle.oci.ref"] != prefix+"/checks:2" {
		t.Fatal("first takeover did not bind Java/checks to the same internal package")
	}
}
