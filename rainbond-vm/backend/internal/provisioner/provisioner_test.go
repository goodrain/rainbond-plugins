package provisioner

import (
	"context"
	"reflect"
	"strings"
	"testing"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/apimachinery/pkg/runtime/schema"
	dynamicfake "k8s.io/client-go/dynamic/fake"
	kubefake "k8s.io/client-go/kubernetes/fake"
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

	assertVMExportSupportContainerResources(t, obj)
	assertSupportContainerResourceCount(t, obj, 1)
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
					"supportContainerResources": []any{
						map[string]any{
							"type": "containerdisk",
							"resources": map[string]any{
								"requests": map[string]any{
									"cpu": "100m",
								},
							},
						},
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
	expectedFeatureGates := []string{"HostDevices", "VMExport", "Snapshot", "DeclarativeHotplugVolumes", "ExpandDisks"}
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

	assertVMExportSupportContainerResources(t, obj)
	assertSupportContainerResourceCount(t, obj, 2)
	assertContainerDiskSupportContainerResourcePreserved(t, obj)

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
	client := newFakeDynamicClient(rainbondCluster("registry.internal:5000", []string{"192.168.109.24"}, nil))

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
	if !found || !reflect.DeepEqual(insecureRegistries, []string{"registry.internal:5000"}) {
		t.Fatalf("expected cdi insecure registries [registry.internal:5000], got %#v", insecureRegistries)
	}

	assertCDIPodResourceRequirements(t, obj)
}

func TestEnsureCDIMergesRegistryWithoutOverridingAdministratorResources(t *testing.T) {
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
					"podResourceRequirements": map[string]any{
						"requests": map[string]any{
							"cpu":    "100m",
							"memory": "60M",
						},
						"limits": map[string]any{
							"cpu":    "750m",
							"memory": "600M",
						},
					},
				},
			},
		},
	}

	client := newFakeDynamicClient(existing, rainbondCluster("registry.internal:5000", []string{"192.168.109.24"}, nil))
	p := New(client)
	wantResources, _, err := unstructured.NestedMap(existing.Object, "spec", "config", "podResourceRequirements")
	if err != nil {
		t.Fatal(err)
	}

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
	expected := []string{"registry.local", "registry.internal:5000"}
	if !found || !reflect.DeepEqual(insecureRegistries, expected) {
		t.Fatalf("expected cdi insecure registries %#v, got %#v", expected, insecureRegistries)
	}

	gotResources, _, err := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
	if err != nil || !reflect.DeepEqual(gotResources, wantResources) {
		t.Fatalf("administrator resources changed: got %#v, want %#v, err=%v", gotResources, wantResources, err)
	}
}

func TestEnsureCDIInitializesMissingResourcesAndPreservesLaterAdminChange(t *testing.T) {
	ctx := context.Background()
	existing := baseCDI("registry.internal:5000")
	unstructured.RemoveNestedField(existing.Object, "spec", "config", "podResourceRequirements")
	client := newFakeDynamicClient(existing, rainbondCluster("registry.internal:5000", []string{"192.168.109.24"}, nil))
	p := New(client)
	if err := p.EnsureCDI(ctx); err != nil {
		t.Fatal(err)
	}
	resource := client.Resource(config.CDIGVR)
	obj, err := resource.Get(ctx, config.CDIName, metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	assertCDIPodResourceRequirements(t, obj)
	if err := unstructured.SetNestedField(obj.Object, "2Gi", "spec", "config", "podResourceRequirements", "requests", "memory"); err != nil {
		t.Fatal(err)
	}
	if _, err := resource.Update(ctx, obj, metav1.UpdateOptions{}); err != nil {
		t.Fatal(err)
	}
	want, _, _ := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
	client.ClearActions()
	for range 2 {
		if err := p.EnsureCDI(ctx); err != nil {
			t.Fatal(err)
		}
	}
	got, err := resource.Get(ctx, config.CDIName, metav1.GetOptions{})
	if err != nil {
		t.Fatal(err)
	}
	actual, _, err := unstructured.NestedMap(got.Object, "spec", "config", "podResourceRequirements")
	if err != nil || !reflect.DeepEqual(actual, want) {
		t.Fatalf("reconciliation overwrote admin's 2Gi request or 4Gi limits: got %#v, want %#v, err=%v", actual, want, err)
	}
	for _, action := range client.Actions() {
		if action.GetVerb() == "update" && action.GetResource() == config.CDIGVR {
			t.Fatal("repeated reconciliation must not update an already configured CDI")
		}
	}
}

func TestEnsureCDIPreservesExplicitEmptyAndPartialResourceConfiguration(t *testing.T) {
	for name, resources := range map[string]map[string]any{
		"empty":               {},
		"memory request only": {"requests": map[string]any{"memory": "2Gi"}},
	} {
		t.Run(name, func(t *testing.T) {
			existing := baseCDI("registry.internal:5000")
			if err := unstructured.SetNestedMap(existing.Object, resources, "spec", "config", "podResourceRequirements"); err != nil {
				t.Fatal(err)
			}
			client := newFakeDynamicClient(existing, rainbondCluster("registry.internal:5000", []string{"192.168.109.24"}, nil))
			if err := New(client).EnsureCDI(context.Background()); err != nil {
				t.Fatal(err)
			}
			obj, err := client.Resource(config.CDIGVR).Get(context.Background(), config.CDIName, metav1.GetOptions{})
			if err != nil {
				t.Fatal(err)
			}
			got, found, err := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
			if err != nil || !found || !reflect.DeepEqual(got, resources) {
				t.Fatalf("explicit resource configuration changed: got %#v, want %#v, err=%v", got, resources, err)
			}
		})
	}
}

func TestEnsureCDIRejectsMalformedConfigurationWithoutUpdate(t *testing.T) {
	for _, field := range []string{"podResourceRequirements", "insecureRegistries"} {
		t.Run(field, func(t *testing.T) {
			existing := baseCDI("registry.internal:5000")
			if err := unstructured.SetNestedField(existing.Object, "unexpected type", "spec", "config", field); err != nil {
				t.Fatal(err)
			}
			client := newFakeDynamicClient(existing, rainbondCluster("registry.internal:5000", []string{"192.168.109.24"}, nil))
			if err := New(client).EnsureCDI(context.Background()); err == nil {
				t.Fatal("malformed existing configuration must return an error")
			}
			for _, action := range client.Actions() {
				if action.GetVerb() == "update" && action.GetResource() == config.CDIGVR {
					t.Fatal("malformed existing configuration must not be overwritten")
				}
			}
		})
	}
}

// capability_id: rainbond-vm.registry-dns.gateway-opt-in
func TestEnsureRegistryDNSKeepsBuiltInRegistryMappedToGateway(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "")
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      config.CoreDNSConfigMapName,
				Namespace: config.CoreDNSNamespace,
			},
			Data: map[string]string{
				config.CoreDNSCorefileKey: ".:53 {\n    errors\n    kubernetes cluster.local in-addr.arpa ip6.arpa {\n        fallthrough in-addr.arpa ip6.arpa\n    }\n    forward . /etc/resolv.conf\n}\n",
			},
		},
	)

	p := New(newFakeDynamicClient(rainbondCluster("goodrain.me", []string{"192.168.109.24", "192.168.109.25"}, nil)), kubeClient)
	if err := p.EnsureRegistryDNS(ctx); err != nil {
		t.Fatalf("ensure registry dns: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, config.CoreDNSConfigMapName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get coredns configmap: %v", err)
	}
	corefile := cm.Data[config.CoreDNSCorefileKey]
	assertContains(t, corefile, "# BEGIN rainbond-vm registry dns")
	assertContains(t, corefile, "192.168.109.24 goodrain.me")
	assertContains(t, corefile, "192.168.109.25 goodrain.me")
	assertContains(t, corefile, "# END rainbond-vm registry dns")
	assertContains(t, corefile, "fallthrough")
}

func TestRegistryImportSettingsKeepsBuiltInRegistryWithPortMappedToGateway(t *testing.T) {
	ctx := context.Background()
	p := New(newFakeDynamicClient(rainbondCluster("goodrain.me:5000", []string{"192.168.109.24"}, nil)))

	settings, err := p.registryImportSettings(ctx)
	if err != nil {
		t.Fatalf("load registry import settings: %v", err)
	}
	if !settings.useGatewayDNS {
		t.Fatalf("expected built-in registry with port to use gateway DNS, got %+v", settings)
	}
}

func TestEnsureRegistryDNSRemovesManagedRecordForCustomRegistry(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "")
	ctx := context.Background()
	const oldManagedRecord = "172.16.177.8 mirrors.lchuike.com"
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      config.CoreDNSConfigMapName,
				Namespace: config.CoreDNSNamespace,
			},
			Data: map[string]string{
				config.CoreDNSCorefileKey: ".:53 {\n    hosts {\n        # BEGIN rainbond-vm registry dns\n        " + oldManagedRecord + "\n        # END rainbond-vm registry dns\n        fallthrough\n    }\n    forward . /etc/resolv.conf\n}\n",
			},
		},
	)

	p := New(newFakeDynamicClient(rainbondCluster("mirrors.lchuike.com", []string{"172.16.177.8"}, nil)), kubeClient)
	if err := p.EnsureRegistryDNS(ctx); err != nil {
		t.Fatalf("ensure registry dns: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, config.CoreDNSConfigMapName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get coredns configmap: %v", err)
	}
	corefile := cm.Data[config.CoreDNSCorefileKey]
	if strings.Contains(corefile, oldManagedRecord) || strings.Contains(corefile, "# BEGIN rainbond-vm registry dns") {
		t.Fatalf("expected custom registry to use upstream DNS, got:\n%s", corefile)
	}
	assertContains(t, corefile, "fallthrough")
}

func TestEnsureRegistryDNSUsesExplicitGatewayModeForCustomRegistry(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "")
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      config.CoreDNSConfigMapName,
				Namespace: config.CoreDNSNamespace,
			},
			Data: map[string]string{
				config.CoreDNSCorefileKey: ".:53 {\n    errors\n    forward . /etc/resolv.conf\n}\n",
			},
		},
	)

	p := New(newFakeDynamicClient(rainbondClusterWithAnnotations("registry.internal", []string{"192.168.109.24"}, nil, map[string]string{
		config.RegistryDNSModeAnnotation: config.RegistryDNSModeGateway,
	})), kubeClient)
	if err := p.EnsureRegistryDNS(ctx); err != nil {
		t.Fatalf("ensure registry dns: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, config.CoreDNSConfigMapName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get coredns configmap: %v", err)
	}
	assertContains(t, cm.Data[config.CoreDNSCorefileKey], "192.168.109.24 registry.internal")
}

func TestEnsureRegistryDNSDiscoversCoreDNSConfigMapByCorefile(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "")
	ctx := context.Background()
	const coreDNSConfigMapName = "rke2-coredns-rke2-coredns"
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      coreDNSConfigMapName,
				Namespace: config.CoreDNSNamespace,
			},
			Data: map[string]string{
				config.CoreDNSCorefileKey: ".:53 {\n    errors\n    forward . /etc/resolv.conf\n}\n",
			},
		},
	)

	p := New(newFakeDynamicClient(rainbondCluster("goodrain.me", []string{"192.168.109.24"}, nil)), kubeClient)
	if err := p.EnsureRegistryDNS(ctx); err != nil {
		t.Fatalf("ensure registry dns: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, coreDNSConfigMapName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get discovered coredns configmap: %v", err)
	}
	assertContains(t, cm.Data[config.CoreDNSCorefileKey], "192.168.109.24 goodrain.me")
}

func TestEnsureRegistryDNSUsesGatewayNodesWhenIngressIPsAreEmpty(t *testing.T) {
	t.Setenv("RBD_NAMESPACE", "")
	ctx := context.Background()
	kubeClient := kubefake.NewSimpleClientset(
		&corev1.ConfigMap{
			ObjectMeta: metav1.ObjectMeta{
				Name:      config.CoreDNSConfigMapName,
				Namespace: config.CoreDNSNamespace,
			},
			Data: map[string]string{
				config.CoreDNSCorefileKey: ".:53 {\n    hosts {\n        # BEGIN rainbond-vm registry dns\n        192.168.109.24 goodrain.me maven.goodrain.me lang.goodrain.me\n        # END rainbond-vm registry dns\n        fallthrough\n    }\n    forward . /etc/resolv.conf\n}\n",
			},
		},
	)

	p := New(newFakeDynamicClient(rainbondClusterWithAnnotations("registry.internal", nil, []map[string]string{
		{"internalIP": "192.168.109.25", "externalIP": "10.10.10.25"},
	}, map[string]string{config.RegistryDNSModeAnnotation: config.RegistryDNSModeGateway})), kubeClient)
	if err := p.EnsureRegistryDNS(ctx); err != nil {
		t.Fatalf("ensure registry dns: %v", err)
	}

	cm, err := kubeClient.CoreV1().ConfigMaps(config.CoreDNSNamespace).Get(ctx, config.CoreDNSConfigMapName, metav1.GetOptions{})
	if err != nil {
		t.Fatalf("get coredns configmap: %v", err)
	}
	corefile := cm.Data[config.CoreDNSCorefileKey]
	assertContains(t, corefile, "192.168.109.25 registry.internal")
	if strings.Contains(corefile, "192.168.109.24 goodrain.me") {
		t.Fatalf("expected old managed registry dns entry to be replaced, got:\n%s", corefile)
	}
	if strings.Count(corefile, "# BEGIN rainbond-vm registry dns") != 1 {
		t.Fatalf("expected one managed registry dns block, got:\n%s", corefile)
	}
}

func newFakeDynamicClient(objects ...runtime.Object) *dynamicfake.FakeDynamicClient {
	scheme := runtime.NewScheme()
	return dynamicfake.NewSimpleDynamicClientWithCustomListKinds(
		scheme,
		map[schema.GroupVersionResource]string{
			config.KubeVirtGVR:        "KubeVirtList",
			config.CDIGVR:             "CDIList",
			config.RainbondClusterGVR: "RainbondClusterList",
		},
		objects...,
	)
}

func rainbondCluster(domain string, gatewayIngressIPs []string, gatewayNodes []map[string]string) *unstructured.Unstructured {
	return rainbondClusterWithAnnotations(domain, gatewayIngressIPs, gatewayNodes, nil)
}

func rainbondClusterWithAnnotations(domain string, gatewayIngressIPs []string, gatewayNodes []map[string]string, annotations map[string]string) *unstructured.Unstructured {
	nodes := make([]any, 0, len(gatewayNodes))
	for _, node := range gatewayNodes {
		entry := map[string]any{}
		for key, value := range node {
			entry[key] = value
		}
		nodes = append(nodes, entry)
	}

	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "rainbond.io/v1alpha1",
			"kind":       "RainbondCluster",
			"metadata": map[string]any{
				"name":        config.RainbondClusterName,
				"namespace":   config.RainbondSystemNamespace,
				"annotations": stringMapToAny(annotations),
			},
			"spec": map[string]any{
				"imageHub": map[string]any{
					"domain": domain,
				},
				"gatewayIngressIPs": stringSliceToAny(gatewayIngressIPs),
				"nodesForGateway":   nodes,
			},
		},
	}
}

func stringMapToAny(values map[string]string) map[string]any {
	if len(values) == 0 {
		return nil
	}
	result := make(map[string]any, len(values))
	for key, value := range values {
		result[key] = value
	}
	return result
}

func assertContains(t *testing.T, value, expected string) {
	t.Helper()
	if !strings.Contains(value, expected) {
		t.Fatalf("expected value to contain %q, got:\n%s", expected, value)
	}
}

func assertVMExportSupportContainerResources(t *testing.T, obj *unstructured.Unstructured) {
	t.Helper()

	items, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "supportContainerResources")
	if err != nil {
		t.Fatalf("read supportContainerResources: %v", err)
	}
	if !found {
		t.Fatal("expected supportContainerResources to exist")
	}

	entry, found := findSupportContainerResourceByType(t, items, "vmexport")
	if !found {
		t.Fatalf("expected vmexport supportContainerResources entry, got %#v", items)
	}

	resources, ok := entry["resources"].(map[string]any)
	if !ok {
		t.Fatalf("expected resources to be a map, got %#v", entry["resources"])
	}

	requests, ok := resources["requests"].(map[string]any)
	if !ok {
		t.Fatalf("expected resources.requests to be a map, got %#v", resources["requests"])
	}
	if requests["cpu"] != "500m" || requests["memory"] != "512Mi" {
		t.Fatalf("expected vmexport requests cpu=500m memory=512Mi, got %#v", requests)
	}

	limits, ok := resources["limits"].(map[string]any)
	if !ok {
		t.Fatalf("expected resources.limits to be a map, got %#v", resources["limits"])
	}
	if limits["cpu"] != "4" || limits["memory"] != "4Gi" {
		t.Fatalf("expected vmexport limits cpu=4 memory=4Gi, got %#v", limits)
	}
}

func assertSupportContainerResourceCount(t *testing.T, obj *unstructured.Unstructured, expected int) {
	t.Helper()

	items, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "supportContainerResources")
	if err != nil {
		t.Fatalf("read supportContainerResources: %v", err)
	}
	if !found || len(items) != expected {
		t.Fatalf("expected %d supportContainerResources entries, got found=%v items=%#v", expected, found, items)
	}
}

func assertContainerDiskSupportContainerResourcePreserved(t *testing.T, obj *unstructured.Unstructured) {
	t.Helper()

	items, found, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "supportContainerResources")
	if err != nil {
		t.Fatalf("read supportContainerResources: %v", err)
	}
	if !found {
		t.Fatal("expected supportContainerResources to exist")
	}

	entry, found := findSupportContainerResourceByType(t, items, "containerdisk")
	if !found {
		t.Fatalf("expected containerdisk supportContainerResources entry to be preserved, got %#v", items)
	}

	resources, ok := entry["resources"].(map[string]any)
	if !ok {
		t.Fatalf("expected containerdisk resources to be a map, got %#v", entry["resources"])
	}
	requests, ok := resources["requests"].(map[string]any)
	if !ok || requests["cpu"] != "100m" {
		t.Fatalf("expected containerdisk requests cpu=100m to be preserved, got %#v", resources["requests"])
	}
}

func assertCDIPodResourceRequirements(t *testing.T, obj *unstructured.Unstructured) {
	t.Helper()

	resources, found, err := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
	if err != nil {
		t.Fatalf("read cdi podResourceRequirements: %v", err)
	}
	if !found {
		t.Fatal("expected cdi podResourceRequirements to exist")
	}

	requests, ok := resources["requests"].(map[string]any)
	if !ok {
		t.Fatalf("expected cdi podResourceRequirements.requests to be a map, got %#v", resources["requests"])
	}
	if requests["cpu"] != "4" || requests["memory"] != "4Gi" {
		t.Fatalf("expected cdi requests cpu=4 memory=4Gi, got %#v", requests)
	}

	limits, ok := resources["limits"].(map[string]any)
	if !ok {
		t.Fatalf("expected cdi podResourceRequirements.limits to be a map, got %#v", resources["limits"])
	}
	if limits["cpu"] != "4" || limits["memory"] != "4Gi" {
		t.Fatalf("expected cdi limits cpu=4 memory=4Gi, got %#v", limits)
	}
}

func findSupportContainerResourceByType(t *testing.T, items []any, resourceType string) (map[string]any, bool) {
	t.Helper()

	for _, item := range items {
		entry, ok := item.(map[string]any)
		if !ok {
			t.Fatalf("expected supportContainerResources entry to be a map, got %#v", item)
		}
		if entry["type"] == resourceType {
			return entry, true
		}
	}
	return nil, false
}
