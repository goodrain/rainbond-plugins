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

	if _, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates"); err != nil {
		t.Fatalf("read featureGates: %v", err)
	} else if found {
		t.Fatal("did not expect featureGates to be written during bootstrap")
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
