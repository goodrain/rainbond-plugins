package admission

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"reflect"
	"sort"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	"k8s.io/apimachinery/pkg/util/validation"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

const (
	TargetContainerAnnotation  = "gpu.rainbond.io/container"
	ManagedResourcesAnnotation = "gpu.rainbond.io/managed-resources"
	ConfigHashAnnotation       = "gpu.rainbond.io/config-hash"

	managedResourceStateVersion = 1
)

// WorkloadMutator applies component GPU configuration to workload Pod templates.
type WorkloadMutator struct{}

type managedResourceState struct {
	Version    int                              `json:"version"`
	Containers map[string][]corev1.ResourceName `json:"containers"`
}

type targetContainer struct {
	index int
	name  string
}

// MutateDeployment applies GPU resources to a Deployment Pod template.
func (WorkloadMutator) MutateDeployment(
	deployment *appsv1.Deployment,
	previous *appsv1.Deployment,
	config models.ComponentGPUConfig,
) (bool, error) {
	if deployment == nil {
		return false, fmt.Errorf("deployment is nil")
	}

	var previousTemplate *corev1.PodTemplateSpec
	if previous != nil {
		previousTemplate = &previous.Spec.Template
	}
	return mutatePodTemplate(&deployment.Spec.Template, previousTemplate, config)
}

// MutateStatefulSet applies GPU resources to a StatefulSet Pod template.
func (WorkloadMutator) MutateStatefulSet(
	statefulSet *appsv1.StatefulSet,
	previous *appsv1.StatefulSet,
	config models.ComponentGPUConfig,
) (bool, error) {
	if statefulSet == nil {
		return false, fmt.Errorf("statefulset is nil")
	}

	var previousTemplate *corev1.PodTemplateSpec
	if previous != nil {
		previousTemplate = &previous.Spec.Template
	}
	return mutatePodTemplate(&statefulSet.Spec.Template, previousTemplate, config)
}

func mutatePodTemplate(
	template *corev1.PodTemplateSpec,
	previous *corev1.PodTemplateSpec,
	config models.ComponentGPUConfig,
) (bool, error) {
	desired, err := desiredResources(config)
	if err != nil {
		return false, err
	}

	previousState := managedResourceState{Version: managedResourceStateVersion}
	if previous != nil {
		previousState, err = parseManagedResourceState(previous.Annotations)
		if err != nil {
			return false, err
		}
	}

	var (
		targets          []targetContainer
		managedStateJSON string
		configHashValue  string
	)
	if len(desired) > 0 {
		targets, err = targetContainers(template)
		if err != nil {
			return false, err
		}

		managedStateJSON, err = encodeManagedResourceState(targets, desired)
		if err != nil {
			return false, fmt.Errorf("encode managed resources annotation: %w", err)
		}
		configHashValue, err = effectiveConfigHash(targets, desired)
		if err != nil {
			return false, fmt.Errorf("hash effective GPU configuration: %w", err)
		}
	}

	before := template.DeepCopy()
	removeManagedResources(template, previous, previousState)
	if len(desired) == 0 {
		removeManagedAnnotations(template)
		return !reflect.DeepEqual(template, before), nil
	}

	for _, target := range targets {
		applyResources(&template.Spec.Containers[target.index], desired)
	}
	setManagedAnnotations(template, managedStateJSON, configHashValue)

	return !reflect.DeepEqual(template, before), nil
}

func desiredResources(config models.ComponentGPUConfig) (corev1.ResourceList, error) {
	if err := config.Validate(); err != nil {
		return nil, err
	}
	if config.GPUType == "" {
		return corev1.ResourceList{}, nil
	}

	desired := corev1.ResourceList{}
	if config.GPUCount > 0 {
		desired[corev1.ResourceName(config.GPUType)] = *resource.NewQuantity(int64(config.GPUCount), resource.DecimalSI)
	}
	if !config.ExclusiveMode && config.GPUMemory > 0 {
		if memoryResource := memoryResourceName(config.GPUType); memoryResource != "" {
			desired[corev1.ResourceName(memoryResource)] = *resource.NewQuantity(config.GPUMemory, resource.DecimalSI)
		}
	}

	return desired, nil
}

func isSupportedManagedResource(name corev1.ResourceName) bool {
	switch name {
	case "nvidia.com/gpu",
		"nvidia.com/vgpu",
		"nvidia.com/gpumem",
		"cambricon.com/vmlu",
		"cambricon.com/mlu.smlu.vmemory",
		"hygon.com/dcunum",
		"hygon.com/dcumem",
		"amd.com/gpu",
		"huawei.com/npu",
		"iluvatar.ai/vgpu":
		return true
	default:
		return false
	}
}

func memoryResourceName(gpuResourceName string) string {
	switch gpuResourceName {
	case "nvidia.com/gpu", "nvidia.com/vgpu":
		return "nvidia.com/gpumem"
	case "cambricon.com/vmlu":
		return "cambricon.com/mlu.smlu.vmemory"
	case "hygon.com/dcunum":
		return "hygon.com/dcumem"
	default:
		return ""
	}
}

func parseManagedResourceState(annotations map[string]string) (managedResourceState, error) {
	empty := managedResourceState{Version: managedResourceStateVersion}
	if annotations == nil {
		return empty, nil
	}

	raw, exists := annotations[ManagedResourcesAnnotation]
	if !exists {
		return empty, nil
	}
	if raw == "" {
		return managedResourceState{}, fmt.Errorf("invalid managed resources annotation: value is empty")
	}

	decoder := json.NewDecoder(bytes.NewBufferString(raw))
	decoder.DisallowUnknownFields()
	var state managedResourceState
	if err := decoder.Decode(&state); err != nil {
		return managedResourceState{}, fmt.Errorf("invalid managed resources annotation: %w", err)
	}
	if err := decoder.Decode(&struct{}{}); err != io.EOF {
		if err == nil {
			err = fmt.Errorf("multiple JSON values")
		}
		return managedResourceState{}, fmt.Errorf("invalid managed resources annotation: %w", err)
	}
	if state.Version != managedResourceStateVersion {
		return managedResourceState{}, fmt.Errorf(
			"invalid managed resources annotation: version %d is not supported",
			state.Version,
		)
	}
	if len(state.Containers) == 0 {
		return managedResourceState{}, fmt.Errorf("invalid managed resources annotation: containers must not be empty")
	}

	for containerName, resources := range state.Containers {
		if problems := validation.IsDNS1123Label(containerName); len(problems) > 0 {
			return managedResourceState{}, fmt.Errorf(
				"invalid managed resources annotation: container %q is invalid: %s",
				containerName,
				problems[0],
			)
		}
		if len(resources) == 0 {
			return managedResourceState{}, fmt.Errorf(
				"invalid managed resources annotation: container %q has no managed resources",
				containerName,
			)
		}

		seen := make(map[corev1.ResourceName]struct{}, len(resources))
		for _, name := range resources {
			if !isSupportedManagedResource(name) {
				return managedResourceState{}, fmt.Errorf(
					"invalid managed resources annotation: managed resource %q is not supported",
					name,
				)
			}
			if _, exists := seen[name]; exists {
				return managedResourceState{}, fmt.Errorf(
					"invalid managed resources annotation: managed resource %q is duplicated for container %q",
					name,
					containerName,
				)
			}
			seen[name] = struct{}{}
		}
	}

	return state, nil
}

func targetContainers(template *corev1.PodTemplateSpec) ([]targetContainer, error) {
	if target, exists := template.Annotations[TargetContainerAnnotation]; exists {
		for index := range template.Spec.Containers {
			if template.Spec.Containers[index].Name == target {
				return []targetContainer{{index: index, name: target}}, nil
			}
		}
		return nil, fmt.Errorf("target container %q not found", target)
	}

	switch len(template.Spec.Containers) {
	case 0:
		return nil, fmt.Errorf("Pod template has no containers")
	case 1:
		return []targetContainer{{index: 0, name: template.Spec.Containers[0].Name}}, nil
	default:
		return nil, fmt.Errorf(
			"Pod template has multiple containers; annotation %q must select the GPU container",
			TargetContainerAnnotation,
		)
	}
}

func removeManagedResources(
	template *corev1.PodTemplateSpec,
	previous *corev1.PodTemplateSpec,
	state managedResourceState,
) {
	if len(state.Containers) == 0 {
		return
	}

	containerIndexes := make(map[string]int, len(template.Spec.Containers))
	for index := range template.Spec.Containers {
		containerIndexes[template.Spec.Containers[index].Name] = index
	}

	for containerName, names := range state.Containers {
		index, exists := containerIndexes[containerName]
		if !exists {
			index, exists = renamedContainerIndex(template, previous, containerName)
		}
		if !exists {
			continue
		}
		container := &template.Spec.Containers[index]
		for _, name := range names {
			delete(container.Resources.Requests, name)
			delete(container.Resources.Limits, name)
		}
		if len(container.Resources.Requests) == 0 {
			container.Resources.Requests = nil
		}
		if len(container.Resources.Limits) == 0 {
			container.Resources.Limits = nil
		}
	}
}

// renamedContainerIndex uses the trusted old object to distinguish a pure
// rename from deletion/replacement. Only the Name field may differ; otherwise
// resources on the new container are treated as user-owned replacement state.
func renamedContainerIndex(
	template *corev1.PodTemplateSpec,
	previous *corev1.PodTemplateSpec,
	managedContainerName string,
) (int, bool) {
	if previous == nil {
		return 0, false
	}

	previousIndex := -1
	previousNames := make(map[string]struct{}, len(previous.Spec.Containers))
	for index := range previous.Spec.Containers {
		name := previous.Spec.Containers[index].Name
		previousNames[name] = struct{}{}
		if name == managedContainerName {
			previousIndex = index
		}
	}
	if previousIndex < 0 || previousIndex >= len(template.Spec.Containers) {
		return 0, false
	}

	candidateName := template.Spec.Containers[previousIndex].Name
	if _, existedBefore := previousNames[candidateName]; existedBefore {
		return 0, false
	}
	previousContainer := previous.Spec.Containers[previousIndex].DeepCopy()
	candidateContainer := template.Spec.Containers[previousIndex].DeepCopy()
	candidateContainer.Name = previousContainer.Name
	if !reflect.DeepEqual(candidateContainer, previousContainer) {
		return 0, false
	}
	return previousIndex, true
}

func applyResources(container *corev1.Container, desired corev1.ResourceList) {
	if container.Resources.Requests == nil {
		container.Resources.Requests = corev1.ResourceList{}
	}
	if container.Resources.Limits == nil {
		container.Resources.Limits = corev1.ResourceList{}
	}

	for name, quantity := range desired {
		container.Resources.Requests[name] = quantity.DeepCopy()
		container.Resources.Limits[name] = quantity.DeepCopy()
	}
}

func encodeManagedResourceState(targets []targetContainer, desired corev1.ResourceList) (string, error) {
	resourceNames := sortedResourceNames(desired)
	state := managedResourceState{
		Version:    managedResourceStateVersion,
		Containers: make(map[string][]corev1.ResourceName, len(targets)),
	}
	for _, target := range targets {
		state.Containers[target.name] = append([]corev1.ResourceName(nil), resourceNames...)
	}

	encoded, err := json.Marshal(state)
	if err != nil {
		return "", err
	}
	return string(encoded), nil
}

func effectiveConfigHash(targets []targetContainer, desired corev1.ResourceList) (string, error) {
	targetNames := make([]string, 0, len(targets))
	for _, target := range targets {
		targetNames = append(targetNames, target.name)
	}
	sort.Strings(targetNames)

	type hashedResource struct {
		Name     corev1.ResourceName `json:"name"`
		Quantity string              `json:"quantity"`
	}
	payload := struct {
		Targets   []string         `json:"targets"`
		Resources []hashedResource `json:"resources"`
	}{
		Targets: targetNames,
	}
	for _, name := range sortedResourceNames(desired) {
		quantity := desired[name]
		payload.Resources = append(payload.Resources, hashedResource{
			Name:     name,
			Quantity: quantity.String(),
		})
	}

	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	hash := sha256.Sum256(encoded)
	return fmt.Sprintf("%x", hash), nil
}

func sortedResourceNames(resources corev1.ResourceList) []corev1.ResourceName {
	names := make([]corev1.ResourceName, 0, len(resources))
	for name := range resources {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		return names[i] < names[j]
	})
	return names
}

func setManagedAnnotations(template *corev1.PodTemplateSpec, managedStateJSON, configHash string) {
	if template.Annotations == nil {
		template.Annotations = map[string]string{}
	}
	template.Annotations[ManagedResourcesAnnotation] = managedStateJSON
	template.Annotations[ConfigHashAnnotation] = configHash
}

func removeManagedAnnotations(template *corev1.PodTemplateSpec) {
	if template.Annotations == nil {
		return
	}

	delete(template.Annotations, ManagedResourcesAnnotation)
	delete(template.Annotations, ConfigHashAnnotation)
	if len(template.Annotations) == 0 {
		template.Annotations = nil
	}
}
