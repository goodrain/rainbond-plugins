package database

import (
	"context"
	"encoding/json"
	"errors"
	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	ktesting "k8s.io/client-go/testing"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func coldFixture(t *testing.T) *clusterFixture {
	t.Helper()
	f := newClusterFixture(t)
	zero := int32(0)
	sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
	sts.Spec.Replicas = &zero
	sts.Status = appsv1.StatefulSetStatus{ObservedGeneration: 1}
	sts.Spec.Template.Spec.Containers[0].Env = []corev1.EnvVar{{Name: "TRIVY_CACHE_DIR", Value: bootstrapCacheDir}, {Name: "TRIVY_SKIP_DB_UPDATE", Value: "true"}}
	sts.Spec.Template.Spec.Volumes[0].PersistentVolumeClaim.ClaimName = "trivy-cache-trivy-server-0"
	sts.Spec.VolumeClaimTemplates = []corev1.PersistentVolumeClaim{{ObjectMeta: metav1.ObjectMeta{Name: "trivy-cache"}}}
	f.client.Tracker().Update(stsResource, sts, "ns")
	f.client.Tracker().Delete(podResource, "ns", "trivy-server-0")
	dep, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
	dep.UID = "cold-operator"
	dep.Spec.Replicas = &zero
	dep.Status = appsv1.DeploymentStatus{ObservedGeneration: 1}
	f.client.AppsV1().Deployments("ns").Update(context.Background(), dep, metav1.UpdateOptions{})
	state, _ := json.Marshal(State{Phase: "initializing", Pending: f.bundle, OperationID: "first-operation"})
	os.WriteFile(filepath.Join(f.a.JournalDir, "state.json"), state, 0600)
	// Simulate controller transitions only, retaining production health checks.
	f.client.PrependReactor("update", "statefulsets", func(action ktesting.Action) (bool, runtime.Object, error) {
		s := action.(ktesting.UpdateAction).GetObject().(*appsv1.StatefulSet).DeepCopy()
		if *s.Spec.Replicas == 0 {
			s.Status = appsv1.StatefulSetStatus{ObservedGeneration: s.Generation}
			f.client.Tracker().Delete(podResource, "ns", "trivy-server-0")
		} else {
			s.Status = statefulStatus()
			f.client.Tracker().Create(podResource, fixturePod(s, "first-pod", true), "ns")
		}
		return true, s, f.client.Tracker().Update(stsResource, s, "ns")
	})
	f.client.PrependReactor("update", "deployments", func(action ktesting.Action) (bool, runtime.Object, error) {
		d := action.(ktesting.UpdateAction).GetObject().(*appsv1.Deployment).DeepCopy()
		if *d.Spec.Replicas == 0 {
			d.Status = appsv1.DeploymentStatus{ObservedGeneration: d.Generation}
		} else {
			d.Status = deploymentStatus()
		}
		return true, d, f.client.Tracker().Update(appsv1.SchemeGroupVersion.WithResource("deployments"), d, "ns")
	})
	return f
}
func TestFirstInstallStartsVerifiedLibraryAndOperatorWithoutWarmFallback(t *testing.T) {
	f := coldFixture(t)
	if err := f.a.CanInitialize(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := f.a.Activate(context.Background(), f.bundle); err == nil {
		t.Fatal("warm guard weakened")
	}
	f.client.ClearActions()
	if err := f.a.Initialize(context.Background(), f.bundle); err != nil {
		t.Fatal(err)
	}
	sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
	if *sts.Spec.Replicas != 1 || len(sts.Spec.Template.Spec.InitContainers) != 1 || sts.Spec.Template.Spec.InitContainers[0].Args[0] != firstInstallDatabaseScript {
		t.Fatal("missing first initializer")
	}
	dep, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
	if *dep.Spec.Replicas != 1 {
		t.Fatal("operator not enabled")
	}
	raw, _ := os.ReadFile(filepath.Join(f.a.JournalDir, "activation.json"))
	var j activationSnapshot
	json.Unmarshal(raw, &j)
	if !j.FirstInstall || j.HadDatabase {
		t.Fatal("invented old library")
	}
	for _, a := range f.client.Actions() {
		if a.GetVerb() != "get" && a.GetVerb() != "update" {
			t.Fatalf("new privilege %s", a.GetVerb())
		}
	}
}
func TestFirstInstallRejectsExistingStateOrWriter(t *testing.T) {
	for _, reason := range []string{"active", "previous", "server", "operator", "pod", "claim", "mount", "initializer", "annotation", "old-cache"} {
		t.Run(reason, func(t *testing.T) {
			f := coldFixture(t)
			sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
			switch reason {
			case "active", "previous":
				s := State{Phase: "initializing", Pending: f.bundle}
				if reason == "active" {
					s.Active = f.bundle
				} else {
					s.Previous = f.bundle
				}
				raw, _ := json.Marshal(s)
				os.WriteFile(filepath.Join(f.a.JournalDir, "state.json"), raw, 0600)
			case "server":
				one := int32(1)
				sts.Spec.Replicas = &one
			case "operator":
				d, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
				one := int32(1)
				d.Spec.Replicas = &one
				f.client.AppsV1().Deployments("ns").Update(context.Background(), d, metav1.UpdateOptions{})
			case "pod":
				f.client.Tracker().Create(podResource, fixturePod(sts, "existing", false), "ns")
			case "claim":
				sts.Spec.Template.Spec.Volumes[0].PersistentVolumeClaim.ClaimName = "foreign"
			case "mount":
				sts.Spec.Template.Spec.Containers[0].VolumeMounts[0].SubPath = "foreign"
			case "initializer":
				sts.Spec.Template.Spec.InitContainers = []corev1.Container{{Name: prepareContainerName}}
			case "annotation":
				sts.Spec.Template.Annotations = map[string]string{bundleAnnotation: f.bundle.ID}
			case "old-cache":
				sts.Spec.Template.Spec.Containers[0].Env[0].Value = "/home/scanner/.cache/trivy/managed/slot-a"
			}
			f.client.Tracker().Update(stsResource, sts, "ns")
			f.client.ClearActions()
			if err := f.a.Initialize(context.Background(), f.bundle); err == nil {
				t.Fatal("unsafe cold accepted")
			}
			for _, a := range f.client.Actions() {
				if a.GetVerb() != "get" {
					t.Fatalf("mutated rejected target %s", a.GetVerb())
				}
			}
		})
	}
}
func TestFirstInstallFailureAndInterruptionStopWithoutRemovingData(t *testing.T) {
	for _, interrupted := range []bool{false, true} {
		t.Run(map[bool]string{false: "failure", true: "interruption"}[interrupted], func(t *testing.T) {
			f := coldFixture(t)
			marker := filepath.Join(f.a.JournalDir, "do-not-delete")
			os.WriteFile(marker, []byte("existing"), 0600)
			if interrupted {
				old, err := f.a.coldSnapshot(context.Background())
				if err != nil {
					t.Fatal(err)
				}
				old.FirstInstall = true
				old.OperationID = "first-operation"
				old.TargetID = f.bundle.ID
				f.writeJournal(t, old)
				if err = f.a.Recover(context.Background()); err != nil {
					t.Fatal(err)
				}
			} else {
				f.a.ReadVersion = func(context.Context) (loadedVersion, error) { return loadedVersion{}, errors.New("not healthy") }
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Millisecond)
				defer cancel()
				if err := f.a.Initialize(ctx, f.bundle); err == nil || !strings.Contains(err.Error(), "首次") {
					t.Fatal(err)
				}
			}
			sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
			dep, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
			if *sts.Spec.Replicas != 0 || *dep.Spec.Replicas != 0 {
				t.Fatal("left writers running")
			}
			if _, err := os.Stat(marker); err != nil {
				t.Fatal("removed data")
			}
		})
	}
}

func TestFirstInstallManagerExplicitActionCommitsAndProtectsExistingLibrary(t *testing.T) {
	f := coldFixture(t)
	m, err := NewManager(f.a.JournalDir, f.a)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	m.state = State{Phase: "ready", Pending: f.bundle, Enabled: true}
	if !m.Status(context.Background()).FirstInstallAvailable {
		t.Fatal("first action not exposed")
	}
	if err = m.Initialize(); err != nil {
		t.Fatal(err)
	}
	state := waitState(t, m, "succeeded")
	if state.Active == nil || state.Previous != nil || state.Pending != nil || state.ActiveOperationID == "" {
		t.Fatal("first library not durably committed")
	}
	m.state.Pending = f.bundle
	if err = m.Initialize(); err == nil {
		t.Fatal("existing library treated as cold")
	}
	if m.Status(context.Background()).FirstInstallAvailable {
		t.Fatal("first action exposed after success")
	}
	if _, err = os.Stat(filepath.Join(m.root, "activation.json")); !os.IsNotExist(err) {
		t.Fatal("committed first journal retained")
	}
}
func TestFirstInstallRecoveryRefusesReplacedResourcesAndRetainsJournal(t *testing.T) {
	f := coldFixture(t)
	old, err := f.a.coldSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	old.FirstInstall = true
	old.OperationID = "interrupted-first"
	f.writeJournal(t, old)
	sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
	sts.UID = "replacement"
	f.client.Tracker().Update(stsResource, sts, "ns")
	if err = f.a.Recover(context.Background()); err == nil {
		t.Fatal("replaced first target adopted")
	}
	if _, err = os.Stat(filepath.Join(f.a.JournalDir, "activation.json")); err != nil {
		t.Fatal("failed first recovery lost journal")
	}
}

func TestFirstInstallStartsOperatorOnlyAfterActualLibraryMatches(t *testing.T) {
	f := coldFixture(t)
	reads := 0
	f.a.ReadVersion = func(context.Context) (loadedVersion, error) {
		dep, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
		expected := int32(0)
		if reads > 0 {
			expected = 1
		}
		if *dep.Spec.Replicas != expected {
			t.Error("operator started before first library validation")
		}
		reads++
		return f.version, nil
	}
	if err := f.a.Initialize(context.Background(), f.bundle); err != nil {
		t.Fatal(err)
	}
	if reads < 2 {
		t.Fatal("actual version was not checked before and after operator startup")
	}
}
func TestFirstInstallRecoveryCommittedOperationNeverStopsHealthyServer(t *testing.T) {
	f := coldFixture(t)
	if err := f.a.Initialize(context.Background(), f.bundle); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(f.a.JournalDir, "activation.json"))
	var j activationSnapshot
	json.Unmarshal(raw, &j)
	state, _ := json.Marshal(State{Phase: "succeeded", Active: f.bundle, ActiveOperationID: j.OperationID})
	os.WriteFile(filepath.Join(f.a.JournalDir, "state.json"), state, 0600)
	f.client.ClearActions()
	if err := f.a.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.client.Actions()) != 0 {
		t.Fatal("committed first installation stopped")
	}
}
func TestFirstInstallStartupRecoveryDoesNotClaimRollback(t *testing.T) {
	f := coldFixture(t)
	old, err := f.a.coldSnapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	old.FirstInstall = true
	old.OperationID = "unfinished"
	f.writeJournal(t, old)
	m, err := NewManager(f.a.JournalDir, f.a)
	if err != nil {
		t.Fatal(err)
	}
	defer m.Close()
	if err = m.StartRecovery(f.a); err != nil {
		t.Fatal(err)
	}
	state := waitState(t, m, "failed")
	if !strings.Contains(state.Message, "没有旧库") || state.Active != nil || state.Pending == nil {
		t.Fatal("first-init recovery invented rollback or lost pending package")
	}
}
