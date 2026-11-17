package service

import (
	"context"
	"reflect"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	"github.com/goodrain/rainbond-vm/backend/internal/model"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
)

func TestGetKubeVirtConfigReadsControlledFieldsAndStatus(t *testing.T) {
	ctx := context.Background()
	client := newFakeDynamicClient(&unstructured.Unstructured{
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
						"featureGates": []any{"VMExport", "HostDevices", "HotplugVolumes"},
					},
					"permittedHostDevices": map[string]any{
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
			"status": map[string]any{
				"phase": "Deployed",
				"conditions": []any{
					map[string]any{
						"type":    "Available",
						"status":  "True",
						"reason":  "AllComponentsReady",
						"message": "All components are ready.",
					},
				},
			},
		},
	})

	svc := NewKubeVirtConfigService(client)
	got, err := svc.Get(ctx)
	if err != nil {
		t.Fatalf("get config: %v", err)
	}

	if !got.KubeVirtExists {
		t.Fatal("expected kubevirtExists=true")
	}
	if got.Phase != "Deployed" {
		t.Fatalf("expected phase Deployed, got %q", got.Phase)
	}
	if !reflect.DeepEqual(got.FeatureGates, []string{"VMExport", "Snapshot", "HostDevices", "DeclarativeHotplugVolumes", "ExpandDisks"}) {
		t.Fatalf("unexpected featureGates %#v", got.FeatureGates)
	}
	if len(got.PCIHostDevices) != 1 || got.PCIHostDevices[0].PCIVendorSelector != "10DE:2208" {
		t.Fatalf("unexpected pciHostDevices %#v", got.PCIHostDevices)
	}
	if len(got.USB) != 1 || len(got.USB[0].Selectors) != 1 || got.USB[0].Selectors[0].Vendor != "08e2" {
		t.Fatalf("unexpected usb %#v", got.USB)
	}
	if len(got.Conditions) != 1 || got.Conditions[0].Type != "Available" {
		t.Fatalf("unexpected conditions %#v", got.Conditions)
	}
}

func TestUpdateKubeVirtConfigPatchesOnlyControlledFields(t *testing.T) {
	ctx := context.Background()
	client := newFakeDynamicClient(&unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "kubevirt.io/v1",
			"kind":       "KubeVirt",
			"metadata": map[string]any{
				"name":      config.KubeVirtName,
				"namespace": config.PluginNamespace,
			},
			"spec": map[string]any{
				"customizeComponents": map[string]any{},
				"workloadUpdateStrategy": map[string]any{
					"workloadUpdateMethods": []any{"LiveMigrate"},
				},
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": []any{"OldGate"},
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
								"pciVendorSelector": "10DE:1AEF",
								"resourceName":      "nvidia.com/old-audio",
							},
						},
						"usb": []any{},
					},
				},
			},
		},
	})

	svc := NewKubeVirtConfigService(client)
	updated, err := svc.Update(ctx, model.UpdateKubeVirtConfigRequest{
		FeatureGates: []string{"Snapshot", "HotplugVolumes", "Snapshot"},
		PCIHostDevices: []model.PCIHostDevice{
			{
				PCIVendorSelector: "10DE:2208",
				ResourceName:      "nvidia.com/rtx3080ti",
			},
		},
		USB: []model.USBHostDevice{
			{
				ResourceName: "kubevirt.io/storage",
				Selectors: []model.USBSelector{
					{Vendor: "08e2", Product: "0008"},
				},
			},
		},
	})
	if err != nil {
		t.Fatalf("update config: %v", err)
	}

	if !reflect.DeepEqual(updated.FeatureGates, []string{"VMExport", "Snapshot", "HostDevices", "DeclarativeHotplugVolumes", "ExpandDisks"}) {
		t.Fatalf("expected normalized featureGates, got %#v", updated.FeatureGates)
	}

	obj, err := client.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace).Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get kubevirt: %v", err)
	}

	featureGates, found, err := unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	if err != nil {
		t.Fatalf("read featureGates: %v", err)
	}
	if !found || !reflect.DeepEqual(featureGates, []string{"VMExport", "Snapshot", "HostDevices", "DeclarativeHotplugVolumes", "ExpandDisks"}) {
		t.Fatalf("unexpected featureGates %#v", featureGates)
	}

	mediatedDevices, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "permittedHostDevices", "mediatedDevices")
	if err != nil {
		t.Fatalf("read mediatedDevices: %v", err)
	}
	if !found || len(mediatedDevices) != 1 {
		t.Fatalf("expected unrelated mediatedDevices to remain, got %#v", mediatedDevices)
	}

	workloadStrategy, found, err := unstructured.NestedMap(obj.Object, "spec", "workloadUpdateStrategy")
	if err != nil {
		t.Fatalf("read workloadUpdateStrategy: %v", err)
	}
	if !found || len(workloadStrategy) == 0 {
		t.Fatalf("expected workloadUpdateStrategy to remain, got %#v", workloadStrategy)
	}
}

func newFakeDynamicClient(objects ...runtime.Object) *dynamicfake.FakeDynamicClient {
	scheme := runtime.NewScheme()
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(
		scheme,
		map[schema.GroupVersionResource]string{
			config.KubeVirtGVR: "KubeVirtList",
		},
		objects...,
	)
}
