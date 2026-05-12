package provisioner

import (
	"context"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
)

func TestEnsureKubeVirtCreatesMinimalBaseResource(t *testing.T) {
	ctx := context.Background()
	client := newFakeDynamicClient()

	p := New(client)
	if err := p.EnsureKubeVirt(ctx); err != nil {
		t.Fatalf("ensure kubevirt: %v", err)
	}

	obj, err := client.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get kubevirt: %v", err)
	}

	if obj.GetName() != config.KubeVirtName {
		t.Fatalf("expected name %q, got %q", config.KubeVirtName, obj.GetName())
	}
	if obj.GetNamespace() != config.PluginNamespace {
		t.Fatalf("expected namespace %q, got %q", config.PluginNamespace, obj.GetNamespace())
	}

	if got, found, err := unstructured.NestedString(obj.Object, "spec", "imagePullPolicy"); err != nil || !found || got != "IfNotPresent" {
		t.Fatalf("expected spec.imagePullPolicy IfNotPresent, got value=%q found=%v err=%v", got, found, err)
	}

	featureGates, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	if err != nil {
		t.Fatalf("read featureGates: %v", err)
	}
	if !found {
		t.Fatal("expected featureGates to be written during bootstrap")
	}
	expected := []string{"VMExport", "Snapshot", "HostDevices", "HotplugVolumes", "DeclarativeHotplugVolumes"}
	if len(featureGates) != len(expected) {
		t.Fatalf("expected %d featureGates, got %#v", len(expected), featureGates)
	}
	for index, item := range expected {
		if featureGates[index] != item {
			t.Fatalf("expected featureGates[%d]=%q, got %#v", index, item, featureGates)
		}
	}

	workloadMethods, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "workloadUpdateStrategy", "workloadUpdateMethods")
	if err != nil {
		t.Fatalf("read workloadUpdateMethods: %v", err)
	}
	if !found || len(workloadMethods) != 1 || workloadMethods[0] != "LiveMigrate" {
		t.Fatalf("expected workloadUpdateMethods [LiveMigrate], got %#v", workloadMethods)
	}

	rolloutStrategy, found, err := unstructured.NestedString(obj.Object, "spec", "configuration", "vmRolloutStrategy")
	if err != nil {
		t.Fatalf("read vmRolloutStrategy: %v", err)
	}
	if !found || rolloutStrategy != "LiveUpdate" {
		t.Fatalf("expected vmRolloutStrategy LiveUpdate, got value=%q found=%v", rolloutStrategy, found)
	}

	maxHotplugRatio, found, err := unstructured.NestedInt64(obj.Object, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio")
	if err != nil {
		t.Fatalf("read maxHotplugRatio: %v", err)
	}
	if !found || maxHotplugRatio != 4 {
		t.Fatalf("expected maxHotplugRatio 4, got value=%d found=%v", maxHotplugRatio, found)
	}
}

func TestEnsureKubeVirtDoesNotOverwriteExistingResource(t *testing.T) {
	ctx := context.Background()
	existing := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "kubevirt.io/v1",
			"kind":       "KubeVirt",
			"metadata": map[string]any{
				"name":      config.KubeVirtName,
				"namespace": config.PluginNamespace,
			},
			"spec": map[string]any{
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": []any{"HostDevices"},
					},
				},
			},
		},
	}

	client := newFakeDynamicClient(existing)
	p := New(client)

	if err := p.EnsureKubeVirt(ctx); err != nil {
		t.Fatalf("ensure kubevirt: %v", err)
	}

	obj, err := client.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get kubevirt: %v", err)
	}

	featureGates, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	if err != nil {
		t.Fatalf("read featureGates: %v", err)
	}
	if !found {
		t.Fatal("expected featureGates to remain present")
	}
	if len(featureGates) != 1 || featureGates[0] != "HostDevices" {
		t.Fatalf("expected existing featureGates to remain untouched, got %#v", featureGates)
	}
}

func TestEnsureCDICreatesBaseResource(t *testing.T) {
	ctx := context.Background()
	client := newFakeDynamicClient()

	p := New(client)
	if err := p.EnsureCDI(ctx); err != nil {
		t.Fatalf("ensure cdi: %v", err)
	}

	obj, err := client.Resource(config.CDIGVR).Get(ctx, config.CDIName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get cdi: %v", err)
	}

	if got, found, err := unstructured.NestedString(obj.Object, "spec", "imagePullPolicy"); err != nil || !found || got != "IfNotPresent" {
		t.Fatalf("expected spec.imagePullPolicy IfNotPresent, got value=%q found=%v err=%v", got, found, err)
	}

	featureGates, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "config", "featureGates")
	if err != nil {
		t.Fatalf("read cdi featureGates: %v", err)
	}
	if !found {
		t.Fatal("expected cdi featureGates to exist")
	}
	if len(featureGates) != 2 || featureGates[0] != "HonorWaitForFirstConsumer" || featureGates[1] != "WebhookPvcRendering" {
		t.Fatalf("unexpected cdi featureGates %#v", featureGates)
	}
}

func newFakeDynamicClient(objects ...runtime.Object) *dynamicfake.FakeDynamicClient {
	scheme := runtime.NewScheme()
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(
		scheme,
		map[schema.GroupVersionResource]string{
			config.KubeVirtGVR: "KubeVirtList",
			config.CDIGVR:      "CDIList",
		},
		objects...,
	)
}
