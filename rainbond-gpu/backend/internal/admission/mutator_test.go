package admission

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/rainbond/rainbond-gpu/internal/models"
)

func TestWorkloadMutatorDeployment(t *testing.T) {
	tests := []struct {
		name       string
		deployment *appsv1.Deployment
		config     models.ComponentGPUConfig
		update     bool
		wantErr    string
		assert     func(*testing.T, *appsv1.Deployment, bool)
	}{
		{
			name:       "shared GPU initializes maps and records managed resources",
			deployment: newDeployment("main"),
			config: models.ComponentGPUConfig{
				GPUType:   "nvidia.com/vgpu",
				GPUCount:  2,
				GPUMemory: 4096,
			},
			assert: func(t *testing.T, deployment *appsv1.Deployment, changed bool) {
				t.Helper()
				if !changed {
					t.Fatal("MutateDeployment() changed = false, want true")
				}
				container := deployment.Spec.Template.Spec.Containers[0]
				assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/vgpu", 2)
				assertResourceQuantity(t, container.Resources.Limits, "nvidia.com/vgpu", 2)
				assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/gpumem", 4096)
				assertResourceQuantity(t, container.Resources.Limits, "nvidia.com/gpumem", 4096)
				assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
					"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
				})
			},
		},
		{
			name: "exclusive GPU omits memory resource",
			deployment: deploymentWithResources(
				map[string]string{
					ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
						"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
					}),
					ConfigHashAnnotation: "old-hash",
				},
				corev1.ResourceList{
					"cpu":               resource.MustParse("500m"),
					"nvidia.com/vgpu":   resource.MustParse("1"),
					"nvidia.com/gpumem": resource.MustParse("1024"),
				},
			),
			config: models.ComponentGPUConfig{
				GPUType:       "nvidia.com/vgpu",
				GPUCount:      1,
				GPUMemory:     8192,
				ExclusiveMode: true,
			},
			update: true,
			assert: func(t *testing.T, deployment *appsv1.Deployment, changed bool) {
				t.Helper()
				if !changed {
					t.Fatal("MutateDeployment() changed = false, want true")
				}
				container := deployment.Spec.Template.Spec.Containers[0]
				assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/vgpu", 1)
				assertResourceAbsent(t, container.Resources.Requests, "nvidia.com/gpumem")
				assertResourceAbsent(t, container.Resources.Limits, "nvidia.com/gpumem")
				assertResourceQuantity(t, container.Resources.Requests, "cpu", 1)
				assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
					"main": {"nvidia.com/vgpu"},
				})
			},
		},
		{
			name: "type switch removes only old managed resources",
			deployment: deploymentWithResources(
				map[string]string{
					ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
						"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
					}),
					ConfigHashAnnotation: "old-hash",
				},
				corev1.ResourceList{
					"cpu":               resource.MustParse("500m"),
					"memory":            resource.MustParse("256Mi"),
					"example.com/fpga":  resource.MustParse("1"),
					"nvidia.com/vgpu":   resource.MustParse("1"),
					"nvidia.com/gpumem": resource.MustParse("1024"),
				},
			),
			config: models.ComponentGPUConfig{
				GPUType:   "cambricon.com/vmlu",
				GPUCount:  3,
				GPUMemory: 2048,
			},
			update: true,
			assert: func(t *testing.T, deployment *appsv1.Deployment, changed bool) {
				t.Helper()
				if !changed {
					t.Fatal("MutateDeployment() changed = false, want true")
				}
				container := deployment.Spec.Template.Spec.Containers[0]
				for _, name := range []corev1.ResourceName{"nvidia.com/vgpu", "nvidia.com/gpumem"} {
					assertResourceAbsent(t, container.Resources.Requests, name)
					assertResourceAbsent(t, container.Resources.Limits, name)
				}
				assertResourceQuantity(t, container.Resources.Requests, "cambricon.com/vmlu", 3)
				assertResourceQuantity(t, container.Resources.Requests, "cambricon.com/mlu.smlu.vmemory", 2048)
				assertResourceQuantity(t, container.Resources.Requests, "example.com/fpga", 1)
				assertResourceQuantity(t, container.Resources.Requests, "cpu", 1)
				assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
					"main": {"cambricon.com/mlu.smlu.vmemory", "cambricon.com/vmlu"},
				})
			},
		},
		{
			name: "zero config cleans managed resources and annotations",
			deployment: deploymentWithResources(
				map[string]string{
					"example.com/owner": "rainbond",
					ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
						"main": {"hygon.com/dcumem", "hygon.com/dcunum"},
					}),
					ConfigHashAnnotation: "old-hash",
				},
				corev1.ResourceList{
					"cpu":              resource.MustParse("250m"),
					"hygon.com/dcunum": resource.MustParse("1"),
					"hygon.com/dcumem": resource.MustParse("1024"),
				},
			),
			config: models.ComponentGPUConfig{},
			update: true,
			assert: func(t *testing.T, deployment *appsv1.Deployment, changed bool) {
				t.Helper()
				if !changed {
					t.Fatal("MutateDeployment() changed = false, want true")
				}
				container := deployment.Spec.Template.Spec.Containers[0]
				assertResourceAbsent(t, container.Resources.Requests, "hygon.com/dcunum")
				assertResourceAbsent(t, container.Resources.Requests, "hygon.com/dcumem")
				assertResourceQuantity(t, container.Resources.Requests, "cpu", 1)
				if _, ok := deployment.Spec.Template.Annotations[ManagedResourcesAnnotation]; ok {
					t.Fatalf("annotation %q still present", ManagedResourcesAnnotation)
				}
				if _, ok := deployment.Spec.Template.Annotations[ConfigHashAnnotation]; ok {
					t.Fatalf("annotation %q still present", ConfigHashAnnotation)
				}
				if got := deployment.Spec.Template.Annotations["example.com/owner"]; got != "rainbond" {
					t.Fatalf("unmanaged annotation = %q, want rainbond", got)
				}
			},
		},
		{
			name: "missing annotated target returns error without mutation",
			deployment: &appsv1.Deployment{
				Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{
					ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{TargetContainerAnnotation: "missing"}},
					Spec:       corev1.PodSpec{Containers: []corev1.Container{{Name: "main"}}},
				}},
			},
			config:  models.ComponentGPUConfig{GPUType: "nvidia.com/gpu", GPUCount: 1},
			wantErr: `target container "missing" not found`,
		},
	}

	mutator := WorkloadMutator{}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			before := tt.deployment.DeepCopy()
			var previous *appsv1.Deployment
			if tt.update {
				previous = before.DeepCopy()
			}
			changed, err := mutator.MutateDeployment(tt.deployment, previous, tt.config)
			if tt.wantErr != "" {
				if err == nil || !strings.Contains(err.Error(), tt.wantErr) {
					t.Fatalf("MutateDeployment() error = %v, want containing %q", err, tt.wantErr)
				}
				if changed {
					t.Fatal("MutateDeployment() changed = true on error")
				}
				if !reflect.DeepEqual(tt.deployment, before) {
					t.Fatal("MutateDeployment() changed workload when target validation failed")
				}
				return
			}
			if err != nil {
				t.Fatalf("MutateDeployment() error = %v", err)
			}
			tt.assert(t, tt.deployment, changed)
		})
	}
}

func TestWorkloadMutatorStatefulSet(t *testing.T) {
	statefulSet := &appsv1.StatefulSet{
		Spec: appsv1.StatefulSetSpec{Template: corev1.PodTemplateSpec{
			Spec: corev1.PodSpec{Containers: []corev1.Container{{Name: "database"}}},
		}},
	}
	config := models.ComponentGPUConfig{
		GPUType:   "hygon.com/dcunum",
		GPUCount:  2,
		GPUMemory: 8192,
	}

	changed, err := (WorkloadMutator{}).MutateStatefulSet(statefulSet, nil, config)
	if err != nil {
		t.Fatalf("MutateStatefulSet() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateStatefulSet() changed = false, want true")
	}
	container := statefulSet.Spec.Template.Spec.Containers[0]
	assertResourceQuantity(t, container.Resources.Requests, "hygon.com/dcunum", 2)
	assertResourceQuantity(t, container.Resources.Limits, "hygon.com/dcunum", 2)
	assertResourceQuantity(t, container.Resources.Requests, "hygon.com/dcumem", 8192)
	assertResourceQuantity(t, container.Resources.Limits, "hygon.com/dcumem", 8192)
	assertManagedAnnotations(t, statefulSet.Spec.Template.Annotations, map[string][]string{
		"database": {"hygon.com/dcumem", "hygon.com/dcunum"},
	})
}

func TestWorkloadMutatorIsIdempotent(t *testing.T) {
	deployment := newDeployment("main", "sidecar")
	deployment.Spec.Template.Annotations = map[string]string{TargetContainerAnnotation: "main"}
	config := models.ComponentGPUConfig{
		GPUType:   "nvidia.com/vgpu",
		GPUCount:  1,
		GPUMemory: 2048,
	}
	mutator := WorkloadMutator{}

	changed, err := mutator.MutateDeployment(deployment, nil, config)
	if err != nil {
		t.Fatalf("first MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("first MutateDeployment() changed = false, want true")
	}
	afterFirst := deployment.DeepCopy()

	changed, err = mutator.MutateDeployment(deployment, afterFirst.DeepCopy(), config)
	if err != nil {
		t.Fatalf("second MutateDeployment() error = %v", err)
	}
	if changed {
		t.Fatal("second MutateDeployment() changed = true, want false")
	}
	if !reflect.DeepEqual(deployment, afterFirst) {
		t.Fatal("second MutateDeployment() changed the workload")
	}
}

func TestWorkloadMutatorPreservesUnmanagedResources(t *testing.T) {
	deployment := deploymentWithResources(
		map[string]string{
			ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
				"main": {"nvidia.com/vgpu"},
			}),
			ConfigHashAnnotation: "old-hash",
		},
		corev1.ResourceList{
			"cpu":              resource.MustParse("750m"),
			"memory":           resource.MustParse("1Gi"),
			"example.com/fpga": resource.MustParse("2"),
			"nvidia.com/vgpu":  resource.MustParse("1"),
			"vendor.io/gpu":    resource.MustParse("7"),
		},
	)

	previous := deployment.DeepCopy()
	_, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
		GPUType:  "nvidia.com/gpu",
		GPUCount: 1,
	})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	container := deployment.Spec.Template.Spec.Containers[0]
	for name, want := range map[corev1.ResourceName]string{
		"cpu":              "750m",
		"memory":           "1Gi",
		"example.com/fpga": "2",
		"vendor.io/gpu":    "7",
	} {
		assertResourceString(t, container.Resources.Requests, name, want)
		assertResourceString(t, container.Resources.Limits, name, want)
	}
	assertResourceAbsent(t, container.Resources.Requests, "nvidia.com/vgpu")
	assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/gpu", 1)
}

func TestWorkloadMutatorTargetsAnnotatedContainer(t *testing.T) {
	deployment := newDeployment("main", "sidecar")
	deployment.Spec.Template.Spec.InitContainers = []corev1.Container{{Name: "init"}}
	mutator := WorkloadMutator{}
	before := deployment.DeepCopy()

	changed, err := mutator.MutateDeployment(deployment, nil, models.ComponentGPUConfig{
		GPUType:   "nvidia.com/vgpu",
		GPUCount:  1,
		GPUMemory: 1024,
	})
	if err == nil || !strings.Contains(err.Error(), TargetContainerAnnotation) {
		t.Fatalf("MutateDeployment() error = %v, want actionable target annotation error", err)
	}
	if changed || !reflect.DeepEqual(deployment, before) {
		t.Fatal("ambiguous target mutated multi-container workload")
	}

	deployment.Spec.Template.Annotations = map[string]string{TargetContainerAnnotation: "main"}
	changed, err = mutator.MutateDeployment(deployment, nil, models.ComponentGPUConfig{
		GPUType:   "cambricon.com/vmlu",
		GPUCount:  2,
		GPUMemory: 4096,
	})
	if err != nil {
		t.Fatalf("targeted MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("targeted MutateDeployment() changed = false, want true")
	}

	main := deployment.Spec.Template.Spec.Containers[0]
	sidecar := deployment.Spec.Template.Spec.Containers[1]
	assertResourceQuantity(t, main.Resources.Requests, "cambricon.com/vmlu", 2)
	assertResourceQuantity(t, main.Resources.Requests, "cambricon.com/mlu.smlu.vmemory", 4096)
	for _, name := range []corev1.ResourceName{
		"nvidia.com/vgpu",
		"nvidia.com/gpumem",
		"cambricon.com/vmlu",
		"cambricon.com/mlu.smlu.vmemory",
	} {
		assertResourceAbsent(t, sidecar.Resources.Requests, name)
		assertResourceAbsent(t, sidecar.Resources.Limits, name)
	}
	assertResourceAbsent(t, deployment.Spec.Template.Spec.InitContainers[0].Resources.Requests, "cambricon.com/vmlu")
}

func TestWorkloadMutatorRejectsWorkloadWithoutContainers(t *testing.T) {
	deployment := newDeployment()
	before := deployment.DeepCopy()

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, nil, models.ComponentGPUConfig{
		GPUType:  "nvidia.com/gpu",
		GPUCount: 1,
	})
	if err == nil || !strings.Contains(err.Error(), "no containers") {
		t.Fatalf("MutateDeployment() error = %v, want no containers error", err)
	}
	if changed || !reflect.DeepEqual(deployment, before) {
		t.Fatal("containerless workload changed on error")
	}
}

func TestWorkloadMutatorRejectsForgedManagedResources(t *testing.T) {
	deployment := deploymentWithResources(
		map[string]string{
			ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
				"main": {"cpu", "memory", "example.com/fpga"},
			}),
			ConfigHashAnnotation: "forged-hash",
		},
		corev1.ResourceList{
			"cpu":              resource.MustParse("500m"),
			"memory":           resource.MustParse("1Gi"),
			"example.com/fpga": resource.MustParse("2"),
		},
	)
	before := deployment.DeepCopy()

	previous := deployment.DeepCopy()
	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
		GPUType:  "amd.com/gpu",
		GPUCount: 1,
	})

	if err == nil || !strings.Contains(err.Error(), `managed resource "cpu" is not supported`) {
		t.Fatalf("MutateDeployment() error = %v, want unsupported managed resource error", err)
	}
	if changed {
		t.Fatal("MutateDeployment() changed = true on forged managed state")
	}
	if !reflect.DeepEqual(deployment, before) {
		t.Fatal("MutateDeployment() changed workload on forged managed state")
	}
}

func TestWorkloadMutatorRejectsInvalidManagedState(t *testing.T) {
	tests := []struct {
		name  string
		state string
	}{
		{name: "malformed JSON", state: `not-json`},
		{name: "unknown version", state: `{"version":2,"containers":{"main":["nvidia.com/gpu"]}}`},
		{name: "unknown field", state: `{"version":1,"containers":{"main":["nvidia.com/gpu"]},"unexpected":true}`},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			deployment := newDeployment("main")
			deployment.Spec.Template.Annotations = map[string]string{
				ManagedResourcesAnnotation: tt.state,
				ConfigHashAnnotation:       "old-hash",
			}
			before := deployment.DeepCopy()

			previous := deployment.DeepCopy()
			changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
				GPUType:  "nvidia.com/gpu",
				GPUCount: 1,
			})

			if err == nil || !strings.Contains(err.Error(), "invalid managed resources annotation") {
				t.Fatalf("MutateDeployment() error = %v, want invalid managed state error", err)
			}
			if changed || !reflect.DeepEqual(deployment, before) {
				t.Fatal("MutateDeployment() changed workload for invalid managed state")
			}
		})
	}
}

func TestWorkloadMutatorPreservesSameNamedResourceInUnmanagedContainer(t *testing.T) {
	deployment := newDeployment("main", "sidecar")
	deployment.Spec.Template.Annotations = map[string]string{TargetContainerAnnotation: "main"}
	deployment.Spec.Template.Spec.Containers[1].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
	}
	config := models.ComponentGPUConfig{GPUType: "nvidia.com/gpu", GPUCount: 1, ExclusiveMode: true}
	mutator := WorkloadMutator{}

	changed, err := mutator.MutateDeployment(deployment, nil, config)
	if err != nil || !changed {
		t.Fatalf("first MutateDeployment() changed = %v, error = %v", changed, err)
	}
	assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
		"main": {"nvidia.com/gpu"},
	})

	previous := deployment.DeepCopy()
	changed, err = mutator.MutateDeployment(deployment, previous, config)
	if err != nil {
		t.Fatalf("second MutateDeployment() error = %v", err)
	}
	if changed {
		t.Fatal("second MutateDeployment() changed = true, want false")
	}
	for _, resources := range []corev1.ResourceList{
		deployment.Spec.Template.Spec.Containers[1].Resources.Requests,
		deployment.Spec.Template.Spec.Containers[1].Resources.Limits,
	} {
		assertResourceQuantity(t, resources, "nvidia.com/gpu", 7)
	}
}

func TestWorkloadMutatorMovesManagedResourcesBetweenTargets(t *testing.T) {
	deployment := newDeployment("main", "sidecar")
	deployment.Spec.Template.Annotations = map[string]string{TargetContainerAnnotation: "main"}
	config := models.ComponentGPUConfig{GPUType: "nvidia.com/vgpu", GPUCount: 1, GPUMemory: 2048}
	mutator := WorkloadMutator{}

	if _, err := mutator.MutateDeployment(deployment, nil, config); err != nil {
		t.Fatalf("main MutateDeployment() error = %v", err)
	}
	mainHash := deployment.Spec.Template.Annotations[ConfigHashAnnotation]
	previous := deployment.DeepCopy()
	deployment.Spec.Template.Annotations[TargetContainerAnnotation] = "sidecar"
	changed, err := mutator.MutateDeployment(deployment, previous, config)
	if err != nil {
		t.Fatalf("sidecar MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("sidecar MutateDeployment() changed = false, want true")
	}

	for _, name := range []corev1.ResourceName{"nvidia.com/vgpu", "nvidia.com/gpumem"} {
		assertResourceAbsent(t, deployment.Spec.Template.Spec.Containers[0].Resources.Requests, name)
		assertResourceAbsent(t, deployment.Spec.Template.Spec.Containers[0].Resources.Limits, name)
		assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[1].Resources.Requests, name, map[corev1.ResourceName]int64{
			"nvidia.com/vgpu":   1,
			"nvidia.com/gpumem": 2048,
		}[name])
	}
	assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
		"sidecar": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
	})
	if got := deployment.Spec.Template.Annotations[ConfigHashAnnotation]; got == mainHash {
		t.Fatal("config hash did not change when target container set changed")
	}
}

func TestWorkloadMutatorRejectsUnsupportedGPUTypeBeforeCleanup(t *testing.T) {
	tests := []string{
		"cpu",
		"memory",
		"example.com/fpga",
		"not a resource",
		"nvidia.com/unknown",
	}

	for _, gpuType := range tests {
		t.Run(gpuType, func(t *testing.T) {
			deployment := deploymentWithResources(
				map[string]string{
					ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
						"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
					}),
					ConfigHashAnnotation: "old-hash",
				},
				corev1.ResourceList{
					"cpu":               resource.MustParse("500m"),
					"nvidia.com/vgpu":   resource.MustParse("1"),
					"nvidia.com/gpumem": resource.MustParse("1024"),
				},
			)
			before := deployment.DeepCopy()

			previous := deployment.DeepCopy()
			changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
				GPUType:  gpuType,
				GPUCount: 1,
			})

			if err == nil || !strings.Contains(err.Error(), "GPU type") || !strings.Contains(err.Error(), "is not supported") {
				t.Fatalf("MutateDeployment() error = %v, want unsupported GPU type error", err)
			}
			if changed {
				t.Fatal("MutateDeployment() changed = true for unsupported GPU type")
			}
			if !reflect.DeepEqual(deployment, before) {
				t.Fatal("MutateDeployment() cleaned resources before validating GPU type")
			}
		})
	}
}

func TestWorkloadMutatorZeroConfigCleansWithoutCurrentTarget(t *testing.T) {
	deployment := deploymentWithResources(
		map[string]string{
			TargetContainerAnnotation: "missing",
			ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
				"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
			}),
			ConfigHashAnnotation: "old-hash",
		},
		corev1.ResourceList{
			"cpu":               resource.MustParse("500m"),
			"nvidia.com/vgpu":   resource.MustParse("1"),
			"nvidia.com/gpumem": resource.MustParse("1024"),
		},
	)

	previous := deployment.DeepCopy()
	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want true")
	}
	container := deployment.Spec.Template.Spec.Containers[0]
	assertResourceAbsent(t, container.Resources.Requests, "nvidia.com/vgpu")
	assertResourceAbsent(t, container.Resources.Requests, "nvidia.com/gpumem")
	assertResourceQuantity(t, container.Resources.Requests, "cpu", 1)
	if got := deployment.Spec.Template.Annotations[TargetContainerAnnotation]; got != "missing" {
		t.Fatalf("target annotation = %q, want missing", got)
	}
	if _, exists := deployment.Spec.Template.Annotations[ManagedResourcesAnnotation]; exists {
		t.Fatal("managed resources annotation still exists after cleanup")
	}
}

func TestWorkloadMutatorHashUsesEffectiveResourcesAndTargets(t *testing.T) {
	deployment := newDeployment("main")
	deployment.Spec.Template.Annotations = map[string]string{TargetContainerAnnotation: "main"}
	mutator := WorkloadMutator{}
	config := models.ComponentGPUConfig{
		GPUType:       "nvidia.com/gpu",
		GPUCount:      1,
		GPUMemory:     1024,
		ExclusiveMode: true,
	}

	if _, err := mutator.MutateDeployment(deployment, nil, config); err != nil {
		t.Fatalf("first MutateDeployment() error = %v", err)
	}
	afterFirst := deployment.DeepCopy()
	firstHash := deployment.Spec.Template.Annotations[ConfigHashAnnotation]

	config.GPUMemory = 8192
	previous := deployment.DeepCopy()
	changed, err := mutator.MutateDeployment(deployment, previous, config)
	if err != nil {
		t.Fatalf("second MutateDeployment() error = %v", err)
	}
	if changed {
		t.Fatal("irrelevant exclusive-mode GPUMemory changed workload")
	}
	if got := deployment.Spec.Template.Annotations[ConfigHashAnnotation]; got != firstHash {
		t.Fatalf("config hash = %q, want unchanged %q", got, firstHash)
	}
	if !reflect.DeepEqual(deployment, afterFirst) {
		t.Fatal("irrelevant exclusive-mode GPUMemory changed workload object")
	}
}

func TestWorkloadMutatorCreateIgnoresForgedManagedState(t *testing.T) {
	deployment := newDeployment("main", "sidecar")
	deployment.Spec.Template.Annotations = map[string]string{
		TargetContainerAnnotation: "main",
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"sidecar": {"nvidia.com/gpu"},
		}),
		ConfigHashAnnotation: "forged-hash",
	}
	deployment.Spec.Template.Spec.Containers[1].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
	}

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, nil, models.ComponentGPUConfig{
		GPUType:       "nvidia.com/gpu",
		GPUCount:      1,
		GPUMemory:     4096,
		ExclusiveMode: true,
	})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want true")
	}
	assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[0].Resources.Requests, "nvidia.com/gpu", 1)
	assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[1].Resources.Requests, "nvidia.com/gpu", 7)
	assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
		"main": {"nvidia.com/gpu"},
	})
	if got := deployment.Spec.Template.Annotations[ConfigHashAnnotation]; got == "forged-hash" {
		t.Fatal("CREATE preserved forged config hash")
	}
}

func TestWorkloadMutatorUpdateUsesPreviousManagedState(t *testing.T) {
	previous := newDeployment("main", "sidecar")
	previous.Spec.Template.Annotations = map[string]string{
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"main": {"nvidia.com/gpumem", "nvidia.com/vgpu"},
		}),
		ConfigHashAnnotation: "trusted-old-hash",
	}
	previous.Spec.Template.Spec.Containers[0].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{
			"nvidia.com/vgpu":   resource.MustParse("1"),
			"nvidia.com/gpumem": resource.MustParse("1024"),
		},
		Limits: corev1.ResourceList{
			"nvidia.com/vgpu":   resource.MustParse("1"),
			"nvidia.com/gpumem": resource.MustParse("1024"),
		},
	}
	previous.Spec.Template.Spec.Containers[1].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"huawei.com/npu": resource.MustParse("3")},
		Limits:   corev1.ResourceList{"huawei.com/npu": resource.MustParse("3")},
	}

	deployment := previous.DeepCopy()
	deployment.Spec.Template.Annotations[ManagedResourcesAnnotation] = managedStateJSON(t, map[string][]string{
		"sidecar": {"huawei.com/npu"},
	})
	deployment.Spec.Template.Annotations[ConfigHashAnnotation] = "forged-new-hash"

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want true")
	}
	for _, name := range []corev1.ResourceName{"nvidia.com/vgpu", "nvidia.com/gpumem"} {
		assertResourceAbsent(t, deployment.Spec.Template.Spec.Containers[0].Resources.Requests, name)
		assertResourceAbsent(t, deployment.Spec.Template.Spec.Containers[0].Resources.Limits, name)
	}
	assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[1].Resources.Requests, "huawei.com/npu", 3)
	assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[1].Resources.Limits, "huawei.com/npu", 3)
	if _, exists := deployment.Spec.Template.Annotations[ManagedResourcesAnnotation]; exists {
		t.Fatal("managed resources annotation still exists after zero-config UPDATE")
	}
	if _, exists := deployment.Spec.Template.Annotations[ConfigHashAnnotation]; exists {
		t.Fatal("config hash annotation still exists after zero-config UPDATE")
	}
}

func TestWorkloadMutatorRebuildsStateWhenManagedContainerIsRenamed(t *testing.T) {
	previous := newDeployment("main")
	previous.Spec.Template.Annotations = map[string]string{
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"main": {"nvidia.com/gpu"},
		}),
		ConfigHashAnnotation: "old-hash",
	}
	previous.Spec.Template.Spec.Containers[0].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
	}
	deployment := previous.DeepCopy()
	deployment.Spec.Template.Spec.Containers[0].Name = "renamed"

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
		GPUType:  "amd.com/gpu",
		GPUCount: 1,
	})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want rebuilt state")
	}
	container := deployment.Spec.Template.Spec.Containers[0]
	assertResourceAbsent(t, container.Resources.Requests, "nvidia.com/gpu")
	assertResourceAbsent(t, container.Resources.Limits, "nvidia.com/gpu")
	assertResourceQuantity(t, container.Resources.Requests, "amd.com/gpu", 1)
	assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
		"renamed": {"amd.com/gpu"},
	})
}

func TestWorkloadMutatorRebuildsStateWhenManagedContainerIsDeleted(t *testing.T) {
	previous := newDeployment("main", "sidecar")
	previous.Spec.Template.Annotations = map[string]string{
		TargetContainerAnnotation: "main",
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"main": {"nvidia.com/gpu"},
		}),
		ConfigHashAnnotation: "old-hash",
	}
	previous.Spec.Template.Spec.Containers[0].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
	}
	deployment := previous.DeepCopy()
	deployment.Spec.Template.Spec.Containers = deployment.Spec.Template.Spec.Containers[1:]
	deployment.Spec.Template.Annotations[TargetContainerAnnotation] = "sidecar"

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{
		GPUType:  "nvidia.com/gpu",
		GPUCount: 1,
	})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want rebuilt state")
	}
	assertResourceQuantity(t, deployment.Spec.Template.Spec.Containers[0].Resources.Requests, "nvidia.com/gpu", 1)
	assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
		"sidecar": {"nvidia.com/gpu"},
	})
}

func TestWorkloadMutatorDoesNotTreatShiftedExistingContainerAsRename(t *testing.T) {
	previous := newDeployment("main", "sidecar")
	previous.Spec.Template.Annotations = map[string]string{
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"main": {"nvidia.com/gpu"},
		}),
		ConfigHashAnnotation: "old-hash",
	}
	previous.Spec.Template.Spec.Containers[0].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
	}
	previous.Spec.Template.Spec.Containers[1].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("3")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("3")},
	}
	deployment := previous.DeepCopy()
	deployment.Spec.Template.Spec.Containers = deployment.Spec.Template.Spec.Containers[1:]

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want managed annotations removed")
	}
	container := deployment.Spec.Template.Spec.Containers[0]
	assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/gpu", 3)
	assertResourceQuantity(t, container.Resources.Limits, "nvidia.com/gpu", 3)
}

func TestWorkloadMutatorDoesNotTreatReplacementContainerAsRename(t *testing.T) {
	previous := newDeployment("main")
	previous.Spec.Template.Annotations = map[string]string{
		ManagedResourcesAnnotation: managedStateJSON(t, map[string][]string{
			"main": {"nvidia.com/gpu"},
		}),
		ConfigHashAnnotation: "old-hash",
	}
	previous.Spec.Template.Spec.Containers[0].Resources = corev1.ResourceRequirements{
		Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
		Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("1")},
	}
	deployment := previous.DeepCopy()
	deployment.Spec.Template.Spec.Containers[0] = corev1.Container{
		Name: "replacement",
		Resources: corev1.ResourceRequirements{
			Requests: corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
			Limits:   corev1.ResourceList{"nvidia.com/gpu": resource.MustParse("7")},
		},
	}

	changed, err := (WorkloadMutator{}).MutateDeployment(deployment, previous, models.ComponentGPUConfig{})
	if err != nil {
		t.Fatalf("MutateDeployment() error = %v", err)
	}
	if !changed {
		t.Fatal("MutateDeployment() changed = false, want managed annotations removed")
	}
	container := deployment.Spec.Template.Spec.Containers[0]
	assertResourceQuantity(t, container.Resources.Requests, "nvidia.com/gpu", 7)
	assertResourceQuantity(t, container.Resources.Limits, "nvidia.com/gpu", 7)
}

func TestWorkloadMutatorSupportsCountOnlyGPUVendors(t *testing.T) {
	for _, gpuType := range []string{"amd.com/gpu", "huawei.com/npu", "iluvatar.ai/vgpu"} {
		t.Run(gpuType, func(t *testing.T) {
			deployment := newDeployment("main")
			config := models.ComponentGPUConfig{
				GPUType:   gpuType,
				GPUCount:  2,
				GPUMemory: 4096,
			}

			changed, err := (WorkloadMutator{}).MutateDeployment(deployment, nil, config)
			if err != nil {
				t.Fatalf("MutateDeployment() error = %v", err)
			}
			if !changed {
				t.Fatal("MutateDeployment() changed = false, want true")
			}
			container := deployment.Spec.Template.Spec.Containers[0]
			if len(container.Resources.Requests) != 1 || len(container.Resources.Limits) != 1 {
				t.Fatalf("count-only resources requests=%v limits=%v", container.Resources.Requests, container.Resources.Limits)
			}
			assertResourceQuantity(t, container.Resources.Requests, corev1.ResourceName(gpuType), 2)
			assertResourceQuantity(t, container.Resources.Limits, corev1.ResourceName(gpuType), 2)
			assertManagedAnnotations(t, deployment.Spec.Template.Annotations, map[string][]string{
				"main": {gpuType},
			})

			previous := deployment.DeepCopy()
			before := deployment.DeepCopy()
			config.GPUMemory = 8192
			changed, err = (WorkloadMutator{}).MutateDeployment(deployment, previous, config)
			if err != nil {
				t.Fatalf("second MutateDeployment() error = %v", err)
			}
			if changed || !reflect.DeepEqual(deployment, before) {
				t.Fatal("count-only vendor changed when ignored GPU memory changed")
			}
		})
	}
}

func newDeployment(containerNames ...string) *appsv1.Deployment {
	containers := make([]corev1.Container, 0, len(containerNames))
	for _, name := range containerNames {
		containers = append(containers, corev1.Container{Name: name})
	}
	return &appsv1.Deployment{
		Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{
			Spec: corev1.PodSpec{Containers: containers},
		}},
	}
}

func deploymentWithResources(annotations map[string]string, resources corev1.ResourceList) *appsv1.Deployment {
	return &appsv1.Deployment{
		Spec: appsv1.DeploymentSpec{Template: corev1.PodTemplateSpec{
			ObjectMeta: metav1.ObjectMeta{Annotations: annotations},
			Spec: corev1.PodSpec{Containers: []corev1.Container{{
				Name: "main",
				Resources: corev1.ResourceRequirements{
					Requests: resources.DeepCopy(),
					Limits:   resources.DeepCopy(),
				},
			}}},
		}},
	}
}

func assertManagedAnnotations(t *testing.T, annotations map[string]string, wantContainers map[string][]string) {
	t.Helper()
	var got managedStateFixture
	if err := json.Unmarshal([]byte(annotations[ManagedResourcesAnnotation]), &got); err != nil {
		t.Fatalf("managed resources annotation is not JSON: %v", err)
	}
	want := managedStateFixture{Version: 1, Containers: wantContainers}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("managed resources state = %#v, want %#v", got, want)
	}
	if got := annotations[ConfigHashAnnotation]; got == "" {
		t.Fatalf("config hash annotation is empty")
	}
}

type managedStateFixture struct {
	Version    int                 `json:"version"`
	Containers map[string][]string `json:"containers"`
}

func managedStateJSON(t *testing.T, containers map[string][]string) string {
	t.Helper()
	encoded, err := json.Marshal(managedStateFixture{Version: 1, Containers: containers})
	if err != nil {
		t.Fatalf("marshal managed state fixture: %v", err)
	}
	return string(encoded)
}

func assertResourceQuantity(t *testing.T, resources corev1.ResourceList, name corev1.ResourceName, want int64) {
	t.Helper()
	quantity, ok := resources[name]
	if !ok {
		t.Fatalf("resource %q is missing from %v", name, resources)
	}
	if got := quantity.Value(); got != want {
		t.Fatalf("resource %q quantity = %d, want %d", name, got, want)
	}
}

func assertResourceString(t *testing.T, resources corev1.ResourceList, name corev1.ResourceName, want string) {
	t.Helper()
	quantity, ok := resources[name]
	if !ok {
		t.Fatalf("resource %q is missing from %v", name, resources)
	}
	if got := quantity.String(); got != want {
		t.Fatalf("resource %q quantity = %q, want %q", name, got, want)
	}
}

func assertResourceAbsent(t *testing.T, resources corev1.ResourceList, name corev1.ResourceName) {
	t.Helper()
	if _, ok := resources[name]; ok {
		t.Fatalf("resource %q unexpectedly present in %v", name, resources)
	}
}
