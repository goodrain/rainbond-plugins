package provisioner

import (
	"context"
	"errors"
	"reflect"

	"github.com/goodrain/rainbond-vm/backend/internal/config"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/client-go/dynamic"
)

// Provisioner bootstraps cluster-scoped KubeVirt resources once their CRDs exist.
type Provisioner struct {
	dynamicClient dynamic.Interface
}

// New creates a provisioner backed by a Kubernetes dynamic client.
func New(dynamicClient dynamic.Interface) *Provisioner {
	return &Provisioner{dynamicClient: dynamicClient}
}

// EnsureKubeVirt creates the base KubeVirt CR when missing and reconciles managed defaults when it already exists.
func (p *Provisioner) EnsureKubeVirt(ctx context.Context) error {
	if p == nil || p.dynamicClient == nil {
		return errors.New("dynamic client is required")
	}

	resource := p.dynamicClient.Resource(config.KubeVirtGVR).Namespace(config.PluginNamespace)
	obj, err := resource.Get(ctx, config.KubeVirtName, metav1.GetOptions{})
	if err == nil {
		changed, err := reconcileKubeVirtDefaults(obj)
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		_, err = resource.Update(ctx, obj, metav1.UpdateOptions{})
		return err
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err = resource.Create(ctx, baseKubeVirt(), metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

// EnsureCDI creates the base CDI CR if it does not exist yet.
func (p *Provisioner) EnsureCDI(ctx context.Context) error {
	if p == nil || p.dynamicClient == nil {
		return errors.New("dynamic client is required")
	}

	resource := p.dynamicClient.Resource(config.CDIGVR)
	obj, err := resource.Get(ctx, config.CDIName, metav1.GetOptions{})
	if err == nil {
		changed, err := reconcileCDIDefaults(obj)
		if err != nil {
			return err
		}
		if !changed {
			return nil
		}
		_, err = resource.Update(ctx, obj, metav1.UpdateOptions{})
		return err
	} else if !apierrors.IsNotFound(err) {
		return err
	}

	_, err = resource.Create(ctx, baseCDI(), metav1.CreateOptions{})
	if apierrors.IsAlreadyExists(err) {
		return nil
	}
	return err
}

func baseKubeVirt() *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "kubevirt.io/v1",
			"kind":       "KubeVirt",
			"metadata": map[string]any{
				"name":      config.KubeVirtName,
				"namespace": config.PluginNamespace,
			},
			"spec": map[string]any{
				"workloadUpdateStrategy": map[string]any{
					"workloadUpdateMethods": []any{
						config.KubeVirtDefaultWorkloadUpdateMethod,
					},
				},
				"configuration": map[string]any{
					"developerConfiguration": map[string]any{
						"featureGates": stringSliceToAny(config.RequiredKubeVirtFeatureGates),
					},
					"supportContainerResources": []any{
						vmExportSupportContainerResource(),
					},
					"vmRolloutStrategy": config.KubeVirtDefaultVMRolloutStrategy,
					"liveUpdateConfiguration": map[string]any{
						"maxHotplugRatio": config.KubeVirtDefaultMaxHotplugRatio,
					},
					"imagePullPolicy": "IfNotPresent",
				},
				"imagePullPolicy": "IfNotPresent",
			},
		},
	}
}

func reconcileKubeVirtDefaults(obj *unstructured.Unstructured) (bool, error) {
	changed := false

	featureGates, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "configuration", "developerConfiguration", "featureGates")
	if err != nil {
		return false, err
	}
	mergedFeatureGates := mergeManagedFeatureGates(featureGates, config.RequiredKubeVirtFeatureGates)
	if !reflect.DeepEqual(featureGates, mergedFeatureGates) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedFeatureGates, "spec", "configuration", "developerConfiguration", "featureGates"); err != nil {
			return false, err
		}
		changed = true
	}

	workloadUpdateMethods, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "workloadUpdateStrategy", "workloadUpdateMethods")
	if err != nil {
		return false, err
	}
	mergedWorkloadUpdateMethods := mergeUniqueStrings(workloadUpdateMethods, []string{config.KubeVirtDefaultWorkloadUpdateMethod})
	if !reflect.DeepEqual(workloadUpdateMethods, mergedWorkloadUpdateMethods) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedWorkloadUpdateMethods, "spec", "workloadUpdateStrategy", "workloadUpdateMethods"); err != nil {
			return false, err
		}
		changed = true
	}

	vmRolloutStrategy, found, err := unstructured.NestedString(obj.Object, "spec", "configuration", "vmRolloutStrategy")
	if err != nil {
		return false, err
	}
	if !found || vmRolloutStrategy != config.KubeVirtDefaultVMRolloutStrategy {
		if err := unstructured.SetNestedField(obj.Object, config.KubeVirtDefaultVMRolloutStrategy, "spec", "configuration", "vmRolloutStrategy"); err != nil {
			return false, err
		}
		changed = true
	}

	maxHotplugRatio, found, err := unstructured.NestedInt64(obj.Object, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio")
	if err != nil {
		return false, err
	}
	if !found || maxHotplugRatio != config.KubeVirtDefaultMaxHotplugRatio {
		if err := unstructured.SetNestedField(obj.Object, config.KubeVirtDefaultMaxHotplugRatio, "spec", "configuration", "liveUpdateConfiguration", "maxHotplugRatio"); err != nil {
			return false, err
		}
		changed = true
	}

	supportContainerResources, _, err := unstructured.NestedSlice(obj.Object, "spec", "configuration", "supportContainerResources")
	if err != nil {
		return false, err
	}
	mergedSupportContainerResources := mergeSupportContainerResources(
		supportContainerResources,
		vmExportSupportContainerResource(),
		config.KubeVirtVMExportSupportType,
	)
	if !reflect.DeepEqual(supportContainerResources, mergedSupportContainerResources) {
		if err := unstructured.SetNestedSlice(obj.Object, mergedSupportContainerResources, "spec", "configuration", "supportContainerResources"); err != nil {
			return false, err
		}
		changed = true
	}

	return changed, nil
}

func reconcileCDIDefaults(obj *unstructured.Unstructured) (bool, error) {
	changed := false

	insecureRegistries, _, err := unstructured.NestedStringSlice(obj.Object, "spec", "config", "insecureRegistries")
	if err != nil {
		return false, err
	}
	mergedInsecureRegistries := mergeUniqueStrings(insecureRegistries, []string{config.CDIDefaultInsecureRegistry})
	if !reflect.DeepEqual(insecureRegistries, mergedInsecureRegistries) {
		if err := unstructured.SetNestedStringSlice(obj.Object, mergedInsecureRegistries, "spec", "config", "insecureRegistries"); err != nil {
			return false, err
		}
		changed = true
	}

	podResourceRequirements := cdiPodResourceRequirements()
	existingPodResourceRequirements, found, err := unstructured.NestedMap(obj.Object, "spec", "config", "podResourceRequirements")
	if err != nil {
		return false, err
	}
	if !found || !reflect.DeepEqual(existingPodResourceRequirements, podResourceRequirements) {
		if err := unstructured.SetNestedMap(obj.Object, podResourceRequirements, "spec", "config", "podResourceRequirements"); err != nil {
			return false, err
		}
		changed = true
	}

	return changed, nil
}

func mergeManagedFeatureGates(existing, defaults []string) []string {
	result := make([]string, 0, len(existing)+len(defaults))
	seen := make(map[string]struct{}, len(existing)+len(defaults))

	add := func(item string) {
		if item == "" || config.IsDeprecatedKubeVirtFeatureGate(item) {
			return
		}
		if _, ok := seen[item]; ok {
			return
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	for _, item := range existing {
		add(item)
	}
	for _, item := range defaults {
		add(item)
	}

	return result
}

func mergeUniqueStrings(existing, defaults []string) []string {
	result := make([]string, 0, len(existing)+len(defaults))
	seen := make(map[string]struct{}, len(existing)+len(defaults))

	for _, item := range existing {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	for _, item := range defaults {
		if _, ok := seen[item]; ok {
			continue
		}
		seen[item] = struct{}{}
		result = append(result, item)
	}

	return result
}

func stringSliceToAny(items []string) []any {
	result := make([]any, 0, len(items))
	for _, item := range items {
		result = append(result, item)
	}
	return result
}

func vmExportSupportContainerResource() map[string]any {
	return map[string]any{
		"type": config.KubeVirtVMExportSupportType,
		"resources": map[string]any{
			"requests": map[string]any{
				"cpu":    config.KubeVirtVMExportCPURequest,
				"memory": config.KubeVirtVMExportMemoryRequest,
			},
			"limits": map[string]any{
				"cpu":    config.KubeVirtVMExportCPULimit,
				"memory": config.KubeVirtVMExportMemoryLimit,
			},
		},
	}
}

func mergeSupportContainerResources(existing []any, managed map[string]any, managedType string) []any {
	result := make([]any, 0, len(existing)+1)
	replaced := false
	for _, item := range existing {
		entry, ok := item.(map[string]any)
		if !ok {
			result = append(result, item)
			continue
		}
		if entry["type"] == managedType {
			result = append(result, managed)
			replaced = true
			continue
		}
		result = append(result, item)
	}
	if !replaced {
		result = append(result, managed)
	}
	return result
}

func baseCDI() *unstructured.Unstructured {
	return &unstructured.Unstructured{
		Object: map[string]any{
			"apiVersion": "cdi.kubevirt.io/v1beta1",
			"kind":       "CDI",
			"metadata": map[string]any{
				"name": config.CDIName,
			},
			"spec": map[string]any{
				"config": map[string]any{
					"featureGates": []any{
						"HonorWaitForFirstConsumer",
						"WebhookPvcRendering",
					},
					"insecureRegistries": []any{
						config.CDIDefaultInsecureRegistry,
					},
					"podResourceRequirements": cdiPodResourceRequirements(),
				},
				"imagePullPolicy": "IfNotPresent",
				"infra": map[string]any{
					"nodeSelector": map[string]any{
						"kubernetes.io/os": "linux",
					},
				},
				"workload": map[string]any{
					"nodeSelector": map[string]any{
						"kubernetes.io/os": "linux",
					},
				},
			},
		},
	}
}

func cdiPodResourceRequirements() map[string]any {
	return map[string]any{
		"requests": map[string]any{
			"cpu":    config.CDIPodCPURequest,
			"memory": config.CDIPodMemoryRequest,
		},
		"limits": map[string]any{
			"cpu":    config.CDIPodCPULimit,
			"memory": config.CDIPodMemoryLimit,
		},
	}
}
