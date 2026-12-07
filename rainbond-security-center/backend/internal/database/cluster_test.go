package database

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/client-go/kubernetes/fake"
	ktesting "k8s.io/client-go/testing"
)

var stsResource = schema.GroupVersionResource{Group: "apps", Version: "v1", Resource: "statefulsets"}
var podResource = schema.GroupVersionResource{Version: "v1", Resource: "pods"}

type clusterFixture struct {
	client  *fake.Clientset
	a       *KubeActivator
	bundle  *Bundle
	version loadedVersion
	deletes int
}

func statefulStatus() appsv1.StatefulSetStatus {
	return appsv1.StatefulSetStatus{ObservedGeneration: 1, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1, CurrentReplicas: 1, CurrentRevision: "ready", UpdateRevision: "ready"}
}
func deploymentStatus() appsv1.DeploymentStatus {
	return appsv1.DeploymentStatus{ObservedGeneration: 1, Replicas: 1, UpdatedReplicas: 1, ReadyReplicas: 1, AvailableReplicas: 1}
}
func fixturePod(sts *appsv1.StatefulSet, uid string, ready bool) *corev1.Pod {
	controller := true
	status := corev1.ConditionFalse
	if ready {
		status = corev1.ConditionTrue
	}
	return &corev1.Pod{ObjectMeta: metav1.ObjectMeta{Name: "trivy-server-0", Namespace: "ns", UID: types.UID(uid), Annotations: sts.Spec.Template.Annotations, OwnerReferences: []metav1.OwnerReference{{APIVersion: "apps/v1", Kind: "StatefulSet", Name: "trivy-server", UID: sts.UID, Controller: &controller}}}, Spec: *sts.Spec.Template.Spec.DeepCopy(), Status: corev1.PodStatus{Conditions: []corev1.PodCondition{{Type: corev1.PodReady, Status: status}}}}
}
func newClusterFixture(t *testing.T) *clusterFixture {
	t.Helper()
	one := int32(1)
	sts := &appsv1.StatefulSet{ObjectMeta: metav1.ObjectMeta{Name: "trivy-server", Namespace: "ns", UID: "owned-statefulset", Generation: 1}, Spec: appsv1.StatefulSetSpec{Replicas: &one, Template: corev1.PodTemplateSpec{Spec: corev1.PodSpec{Volumes: []corev1.Volume{{Name: "trivy-cache", VolumeSource: corev1.VolumeSource{PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: "cache"}}}}, Containers: []corev1.Container{{Name: "trivy-server", Image: "trivy:0.71.1", VolumeMounts: []corev1.VolumeMount{{Name: "trivy-cache", MountPath: "/home/scanner/.cache/trivy"}}, Env: []corev1.EnvVar{{Name: "TRIVY_DB_REPOSITORY", Value: "old/db:2"}, {Name: "TRIVY_CACHE_DIR", Value: "/home/scanner/.cache/trivy"}, {Name: "KEEP", Value: "yes"}}}}}}}, Status: statefulStatus()}
	dep := &appsv1.Deployment{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator", Namespace: "ns", Generation: 1}, Spec: appsv1.DeploymentSpec{Replicas: &one}, Status: deploymentStatus()}
	c := fake.NewSimpleClientset(sts, dep, fixturePod(sts, "initial-pod", true), &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator-trivy-config", Namespace: "ns"}, Data: map[string]string{"keep": "yes", "trivy.javaDbRepository": "old/java:1", "trivy.configFile": "scan:\n  parallel: 2\n"}}, &corev1.ConfigMap{ObjectMeta: metav1.ObjectMeta{Name: "trivy-operator", Namespace: "ns"}})
	b, err := ReadPackage(context.Background(), bytes.NewReader(testPackage(t)), t.TempDir(), DefaultLimits())
	if err != nil {
		t.Fatal(err)
	}
	f := &clusterFixture{client: c, bundle: b, version: loadedVersion{Version: ScannerVersion, VulnerabilityDB: Metadata{Version: 2, UpdatedAt: b.Artifacts["db"].UpdatedAt}}}
	f.a = NewKubeActivator(c, "ns", "plugin:8080", "http://trivy:4954", t.TempDir())
	f.a.PollInterval = time.Millisecond
	f.a.ReadVersion = func(context.Context) (loadedVersion, error) { return f.version, nil }
	c.PrependReactor("delete", "pods", func(action ktesting.Action) (bool, runtime.Object, error) {
		deletion := action.(ktesting.DeleteAction)
		if action.GetNamespace() != "ns" || deletion.GetName() != "trivy-server-0" {
			t.Error("delete outside the named scanner Pod")
		}
		object, err := c.Tracker().Get(podResource, "ns", "trivy-server-0")
		if err != nil {
			return true, nil, err
		}
		pod := object.(*corev1.Pod)
		options := deletion.GetDeleteOptions()
		if options.Preconditions == nil || options.Preconditions.UID == nil || *options.Preconditions.UID != pod.UID {
			t.Error("Pod deletion did not pin the observed UID")
		}
		object, err = c.Tracker().Get(stsResource, "ns", "trivy-server")
		if err != nil {
			return true, nil, err
		}
		current := object.(*appsv1.StatefulSet).DeepCopy()
		f.deletes++
		c.Tracker().Delete(podResource, "ns", "trivy-server-0")
		c.Tracker().Create(podResource, fixturePod(current, "restored-pod", true), "ns")
		current.Status = statefulStatus()
		c.Tracker().Update(stsResource, current, "ns")
		return true, nil, nil
	})
	return f
}
func (f *clusterFixture) old(t *testing.T) activationSnapshot {
	t.Helper()
	s, err := f.a.snapshot(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	s.HadDatabase = true
	s.OldVersion = f.version
	s.OperationID = "new-operation"
	s.TargetID = f.bundle.ID
	return s
}
func (f *clusterFixture) writeJournal(t *testing.T, s activationSnapshot) {
	t.Helper()
	data, _ := json.Marshal(s)
	if err := os.WriteFile(filepath.Join(f.a.JournalDir, "activation.json"), data, 0600); err != nil {
		t.Fatal(err)
	}
}
func (f *clusterFixture) breakPod(t *testing.T) {
	t.Helper()
	sts, err := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	sts.Status.ReadyReplicas = 0
	sts.Status.CurrentRevision = "previous"
	sts.Status.UpdateRevision = "failed-init"
	f.client.Tracker().Update(stsResource, sts, "ns")
	pod := fixturePod(sts, "failed-init-pod", false)
	f.client.Tracker().Update(podResource, pod, "ns")
}
func TestClusterActivationPreservesSettingsAndBoundsCaches(t *testing.T) {
	f := newClusterFixture(t)
	f.a.Verify = func(context.Context, *Bundle) error { return nil }
	for i, suffix := range []string{"slot-a", "slot-b", "slot-a"} {
		b := *f.bundle
		b.ID = strings.Repeat(string(rune('a'+i)), 64)
		if err := f.a.Activate(context.Background(), &b); err != nil {
			t.Fatal(err)
		}
		if err := f.a.Commit(); err != nil {
			t.Fatal(err)
		}
		sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
		found := false
		for _, v := range sts.Spec.Template.Spec.Containers[0].Env {
			if v.Name == "TRIVY_CACHE_DIR" && strings.HasSuffix(v.Value, suffix) {
				found = true
			}
		}
		if !found || len(sts.Spec.Template.Spec.InitContainers) != 1 {
			t.Fatal("unbounded/missing cache initialization")
		}
	}
	cm, _ := f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	if cm.Data["keep"] != "yes" || !strings.Contains(cm.Data["trivy.configFile"], "parallel: 2") {
		t.Fatal("unrelated configuration lost")
	}
}
func TestFailedInitRollbackRebuildsOnlyOwnedPodAndWaitsForOldLibrary(t *testing.T) {
	f := newClusterFixture(t)
	f.a.Verify = func(context.Context, *Bundle) error { f.breakPod(t); return errors.New("bad init") }
	if err := f.a.Activate(context.Background(), f.bundle); err == nil {
		t.Fatal("failed init accepted")
	}
	if f.deletes != 1 {
		t.Fatal("OrderedReady rollback did not rebuild exactly one owned Pod")
	}
	if _, err := os.Stat(filepath.Join(f.a.JournalDir, "activation.json")); !os.IsNotExist(err) {
		t.Fatal("healthy rollback not finalized")
	}
	cm, _ := f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	if cm.Data["trivy.javaDbRepository"] != "old/java:1" {
		t.Fatal("old library configuration not restored")
	}
}
func TestRecoveryKeepsJournalWhenOwnerOrOldVersionCannotBeConfirmed(t *testing.T) {
	for _, reason := range []string{"owner", "uid", "version"} {
		t.Run(reason, func(t *testing.T) {
			f := newClusterFixture(t)
			old := f.old(t)
			f.writeJournal(t, old)
			sts, _ := f.client.AppsV1().StatefulSets("ns").Get(context.Background(), "trivy-server", metav1.GetOptions{})
			sts.Spec.Template.Spec.Containers[0].Env = append(sts.Spec.Template.Spec.Containers[0].Env, corev1.EnvVar{Name: "TRIVY_SKIP_DB_UPDATE", Value: "false"})
			f.client.Tracker().Update(stsResource, sts, "ns")
			f.breakPod(t)
			pod, _ := f.client.CoreV1().Pods("ns").Get(context.Background(), "trivy-server-0", metav1.GetOptions{})
			if reason == "owner" {
				pod.OwnerReferences[0].UID = "somebody-else"
			}
			if reason == "uid" {
				pod.UID = ""
			}
			f.client.Tracker().Update(podResource, pod, "ns")
			if reason == "version" {
				f.a.ReadVersion = func(context.Context) (loadedVersion, error) {
					wrong := f.version
					wrong.VulnerabilityDB.UpdatedAt = wrong.VulnerabilityDB.UpdatedAt.Add(time.Hour)
					return wrong, nil
				}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
			defer cancel()
			if err := f.a.Recover(ctx); err == nil {
				t.Fatal("unconfirmed recovery accepted")
			}
			if _, err := os.Stat(filepath.Join(f.a.JournalDir, "activation.json")); err != nil {
				t.Fatal("failed recovery destroyed journal")
			}
			if reason != "version" && f.deletes != 0 {
				t.Fatal("unowned Pod deleted")
			}
			if f.deletes > 1 {
				t.Fatal("unbounded Pod deletion")
			}
		})
	}
}
func TestSameBundleInterruptedOperationIsNotMistakenForCommit(t *testing.T) {
	f := newClusterFixture(t)
	old := f.old(t)
	f.writeJournal(t, old)
	state, _ := json.Marshal(State{Phase: "succeeded", Active: f.bundle, ActiveOperationID: "earlier-operation"})
	os.WriteFile(filepath.Join(f.a.JournalDir, "state.json"), state, 0600)
	cm, _ := f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	cm.Data["trivy.javaDbRepository"] = "interrupted-change"
	f.client.CoreV1().ConfigMaps("ns").Update(context.Background(), cm, metav1.UpdateOptions{})
	if err := f.a.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	cm, _ = f.client.CoreV1().ConfigMaps("ns").Get(context.Background(), "trivy-operator-trivy-config", metav1.GetOptions{})
	if cm.Data["trivy.javaDbRepository"] != "old/java:1" {
		t.Fatal("same bundle ID incorrectly skipped rollback")
	}
	f.writeJournal(t, old)
	state, _ = json.Marshal(State{Phase: "succeeded", Active: f.bundle, ActiveOperationID: old.OperationID})
	os.WriteFile(filepath.Join(f.a.JournalDir, "state.json"), state, 0600)
	f.client.ClearActions()
	if err := f.a.Recover(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(f.client.Actions()) != 0 {
		t.Fatal("durable committed operation was rolled back")
	}
}
func TestRolloutDoesNotAcceptOldReadyPlusNewBadOperatorPod(t *testing.T) {
	f := newClusterFixture(t)
	dep, _ := f.client.AppsV1().Deployments("ns").Get(context.Background(), "trivy-operator", metav1.GetOptions{})
	dep.Spec.Strategy.Type = appsv1.RollingUpdateDeploymentStrategyType
	dep.Status.Replicas = 2
	dep.Status.UpdatedReplicas = 1
	dep.Status.ReadyReplicas = 1
	f.client.AppsV1().Deployments("ns").Update(context.Background(), dep, metav1.UpdateOptions{})
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Millisecond)
	defer cancel()
	if err := f.a.verify(ctx, f.bundle); err == nil {
		t.Fatal("mixed old/new rollout falsely succeeded")
	}
}
func TestActivationRejectsMissingOrUnsafeConfiguration(t *testing.T) {
	f := newClusterFixture(t)
	f.a.ServerURL = ":bad"
	if err := f.a.Activate(context.Background(), f.bundle); err == nil {
		t.Fatal("malformed service URL accepted")
	}
	a := NewKubeActivator(fake.NewSimpleClientset(), "ns", "plugin:8080", "http://localhost", t.TempDir())
	if err := a.Activate(context.Background(), f.bundle); err == nil {
		t.Fatal("missing service accepted")
	}
	os.WriteFile(filepath.Join(a.JournalDir, "activation.json"), []byte("broken"), 0600)
	if err := a.Recover(context.Background()); err == nil {
		t.Fatal("corrupt journal accepted")
	}
}

func TestVersionReaderUsesActualPayloadAndRejectsRedirects(t *testing.T) {
	f := newClusterFixture(t)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/redirect/version" {
			http.Redirect(w, r, "/version", 302)
			return
		}
		if r.URL.Path == "/broken/version" {
			w.Write([]byte("broken"))
			return
		}
		json.NewEncoder(w).Encode(f.version)
	}))
	defer server.Close()
	f.a.ReadVersion = nil
	f.a.ServerURL = server.URL
	value, err := f.a.version(context.Background())
	if err != nil || !value.VulnerabilityDB.UpdatedAt.Equal(f.version.VulnerabilityDB.UpdatedAt) {
		t.Fatal(value, err)
	}
	for _, suffix := range []string{"/redirect", "/broken"} {
		f.a.ServerURL = server.URL + suffix
		if _, err = f.a.version(context.Background()); err == nil {
			t.Fatal("invalid version response accepted")
		}
	}
}
