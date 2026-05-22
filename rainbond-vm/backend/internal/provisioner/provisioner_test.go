package provisioner

import (
	"context"
	"reflect"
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
	expected := config.RequiredKubeVirtFeatureGates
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
	if !found || len(workloadMethods) != 1 || workloadMethods[0] != config.KubeVirtDefaultWorkloadUpdateMethod {
		t.Fatalf("expected workloadUpdateMethods [LiveMigrate], got %#v", workloadMethods)
	}

	rolloutStrategy, found, err := unstructured.NestedString(obj.Object, "spec", "configuration", "vmRolloutStrategy")
	if err != nil {
		t.Fatalf("read vmRolloutStrategy: %v", err)
	}
	if !found || rolloutStrategy != config.KubeVirtDefaultVMRolloutStrategy {
		t.Fatalf("expected vmRolloutStrategy LiveUpdate, got value=%q found=%v", rolloutStrategy, found)
	}

	maxHotplugRatio, found, err := unstructured.NestedInt64(obj.Object, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio")
	if err != nil {
		t.Fatalf("read maxHotplugRatio: %v", err)
	}
	if !found || maxHotplugRatio != config.KubeVirtDefaultMaxHotplugRatio {
		t.Fatalf("expected maxHotplugRatio 4, got value=%d found=%v", maxHotplugRatio, found)
	}
}

func TestEnsureKubeVirtMergesManagedDefaultsIntoExistingResource(t *testing.T) {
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
				"workloadUpdateStrategy": map[string]any{
					"workloadUpdateMethods": []any{"Evict"},
				},
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": []any{"HostDevices", "HotplugVolumes"},
					},
					"vmRolloutStrategy": "Stage",
					"liveUpdateConfiguration": map[string]any{
						"maxHotplugRatio": int64(2),
					},
					"permittedHostDevices": map[string]any{
						"mediatedDevices": []any{
							map[string]any{
								"mediatedDeviceType": "nvidia-222",
								"resourceName":       "nvidia.com/vgpu",
							},
						},
						"pciHostDevices": []any{
							map[string]any{
								"pciVendorSelector": "10DE:2208",
								"resourceName":      "nvidia.com/rtx3080ti",
							},
						},
						"usb": []any{
							map[string]any{
								"resourceName": "kubevirt.io/storage",
								"selectors": []any{
									map[string]any{
										"vendor":  "08e2",
										"product": "0008",
									},
								},
							},
						},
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
	expectedFeatureGates := []string{"HostDevices", "VMExport", "Snapshot", "DeclarativeHotplugVolumes"}
	if !reflect.DeepEqual(featureGates, expectedFeatureGates) {
		t.Fatalf("expected merged featureGates %#v, got %#v", expectedFeatureGates, featureGates)
	}

	workloadMethods, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "workloadUpdateStrategy", "workloadUpdateMethods")
	if err != nil {
		t.Fatalf("read workloadUpdateMethods: %v", err)
	}
	if !found || !reflect.DeepEqual(workloadMethods, []string{"Evict", config.KubeVirtDefaultWorkloadUpdateMethod}) {
		t.Fatalf("expected merged workloadUpdateMethods, got %#v", workloadMethods)
	}

	rolloutStrategy, found, err := unstructured.NestedString(obj.Object, "spec", "configuration", "vmRolloutStrategy")
	if err != nil {
		t.Fatalf("read vmRolloutStrategy: %v", err)
	}
	if !found || rolloutStrategy != config.KubeVirtDefaultVMRolloutStrategy {
		t.Fatalf("expected vmRolloutStrategy %q, got %q", config.KubeVirtDefaultVMRolloutStrategy, rolloutStrategy)
	}

	maxHotplugRatio, found, err := unstructured.NestedInt64(obj.Object, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio")
	if err != nil {
		t.Fatalf("read maxHotplugRatio: %v", err)
	}
	if !found || maxHotplugRatio != config.KubeVirtDefaultMaxHotplugRatio {
		t.Fatalf("expected maxHotplugRatio %d, got %d", config.KubeVirtDefaultMaxHotplugRatio, maxHotplugRatio)
	}

	pciHostDevices, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "pciHostDevices")
	if err != nil {
		t.Fatalf("read pciHostDevices: %v", err)
	}
	if !found || len(pciHostDevices) != 1 {
		t.Fatalf("expected pciHostDevices to remain, got %#v", pciHostDevices)
	}

	usbDevices, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "usb")
	if err != nil {
		t.Fatalf("read usb: %v", err)
	}
	if !found || len(usbDevices) != 1 {
		t.Fatalf("expected usb devices to remain, got %#v", usbDevices)
	}

	mediatedDevices, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "mediatedDevices")
	if err != nil {
		t.Fatalf("read mediatedDevices: %v", err)
	}
	if !found || len(mediatedDevices) != 1 {
		t.Fatalf("expected mediatedDevices to remain, got %#v", mediatedDevices)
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

	insecureRegistries, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "config", "insecureRegistries")
	if err != nil {
		t.Fatalf("read cdi insecure registries: %v", err)
	}
	if !found || !reflect.DeepEqual(insecureRegistries, []string{"goodrain.me"}) {
		t.Fatalf("expected cdi insecure registries [goodrain.me], got %#v", insecureRegistries)
	}
}

func TestEnsureCDIMergesInsecureRegistryIntoExistingResource(t *testing.T) {
	ctx := context.Background()
	existing := &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "cdi.kubevirt.io/v1beta1",
			"kind":       "CDI",
			"metadata": map[string]any{
				"name": config.CDIName,
			},
			"spec": map[string]any{
				"config": map[string]any{
					"featureGates": []any{"HonorWaitForFirstConsumer"},
					"insecureRegistries": []any{
						"registry.local",
					},
				},
			},
		},
	}

	client := newFakeDynamicClient(existing)
	p := New(client)

	if err := p.EnsureCDI(ctx); err != nil {
		t.Fatalf("ensure cdi: %v", err)
	}

	obj, err := client.Resource(config.CDIGVR).Get(ctx, config.CDIName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get cdi: %v", err)
	}
	insecureRegistries, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "config", "insecureRegistries")
	if err != nil {
		t.Fatalf("read cdi insecure registries: %v", err)
	}
	expected := []string{"registry.local", "goodrain.me"}
	if !found || !reflect.DeepEqual(insecureRegistries, expected) {
		t.Fatalf("expected cdi insecure registries %#v, got %#v", expected, insecureRegistries)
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
