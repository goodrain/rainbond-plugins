package gpu

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/rainbond/rainbond-gpu/pkg/prometheus"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/runtime"
	"k8s.io/client-go/kubernetes/fake"
)

func TestGetGPUOverviewIncludesPlatformAndUnknownAllocations(t *testing.T) {
	responses := map[string]string{
		"nodeGPUOverview": queryVector(),
		"hami_node_gpu_overview": queryVector(
			`{"metric":{"device_cores":"0","device_index":"0","device_memory_limit":"24576","device_type":"NVIDIA GeForce RTX 3090","device_uuid":"GPU-8492f0fa","node":"gpu-node","shared_containers":"2","zone":"vGPU"},"value":[1782294416.774,"9663676416"]}`,
		),
		"GPUDeviceMemoryLimit": queryVector(),
		"hami_gpu_memory_limit_bytes": queryVector(
			`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"25769803776"]}`,
		),
		"GPUDeviceMemoryAllocated": queryVector(),
		"hami_gpu_memory_allocated_bytes": queryVector(
			`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"9663676416"]}`,
		),
		"hami_host_gpu_memory_used_bytes": queryVector(
			`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"8682471424"]}`,
		),
		"hami_vgpu_memory_allocated_bytes": queryVector(
			`{"metric":{"container_index":"0","device_uuid":"GPU-8492f0fa","namespace":"default","node":"gpu-node","pod":"demo-cuda-abc","zone":"vGPU"},"value":[1782294423.241,"1073741824"]}`,
			`{"metric":{"container_index":"7","device_uuid":"GPU-8492f0fa","namespace":"external","node":"gpu-node","pod":"manual-pod","zone":"vGPU"},"value":[1782294423.241,"8589934592"]}`,
		),
		"hami_vgpu_memory_used_bytes": queryVector(
			`{"metric":{"container":"cuda","device_uuid":"GPU-8492f0fa","namespace":"default","node":"gpu-node","pod":"demo-cuda-abc","vdevice_index":"0","zone":"vGPU"},"value":[1782294423.241,"901907456"]}`,
			`{"metric":{"container":"engine","device_uuid":"GPU-8492f0fa","namespace":"external","node":"gpu-node","pod":"manual-pod","vdevice_index":"0","zone":"vGPU"},"value":[1782294423.241,"7151288320"]}`,
		),
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		query := r.URL.Query().Get("query")
		response, ok := responses[query]
		if !ok {
			t.Fatalf("unexpected Prometheus query %q", query)
		}
		w.Header().Set("Content-Type", "application/json")
		fmt.Fprint(w, response)
	}))
	t.Cleanup(server.Close)

	node := &corev1.Node{
		ObjectMeta: metav1.ObjectMeta{
			Name:        "gpu-node",
			Annotations: map[string]string{AnnotationHAMiHandshake: "Requesting_2026.09.03"},
		},
		Status: corev1.NodeStatus{
			Allocatable: corev1.ResourceList{
				corev1.ResourceName("nvidia.com/gpu"): resource.MustParse("10"),
			},
			Conditions: []corev1.NodeCondition{{Type: corev1.NodeReady, Status: corev1.ConditionTrue}},
		},
	}
	platformPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:      "demo-cuda-abc",
			Namespace: "default",
			Labels: map[string]string{
				"service_id":    "service-1",
				"service_alias": "demo-cuda",
				"app_id":        "region-app-1",
				"rainbond_app":  "demo-app",
				"tenant_id":     "tenant-1",
				"tenant_name":   "default",
			},
			OwnerReferences: []metav1.OwnerReference{{Kind: "ReplicaSet", Name: "demo-cuda-5658cf7444"}},
		},
		Spec: corev1.PodSpec{
			NodeName: "gpu-node",
			Containers: []corev1.Container{{
				Name: "cuda",
				Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
					corev1.ResourceName("nvidia.com/gpu"): resource.MustParse("1"),
				}},
			}},
		},
		Status: corev1.PodStatus{Phase: corev1.PodRunning},
	}
	unknownPod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{Name: "manual-pod", Namespace: "external"},
		Spec: corev1.PodSpec{
			NodeName: "gpu-node",
			Containers: []corev1.Container{{
				Name: "engine",
				Resources: corev1.ResourceRequirements{Requests: corev1.ResourceList{
					corev1.ResourceName("nvidia.com/gpu"): resource.MustParse("1"),
				}},
			}},
		},
		Status: corev1.PodStatus{Phase: corev1.PodRunning},
	}

	collector := NewCollector(fake.NewSimpleClientset(node, platformPod, unknownPod), prometheus.NewClient(server.URL))
	overview, err := collector.GetGPUOverview(context.Background())
	if err != nil {
		t.Fatalf("GetGPUOverview returned error: %v", err)
	}

	if overview.TotalNodes != 1 || overview.TotalGPUs != 1 || overview.AllocatedGPUs != 1 {
		t.Fatalf("unexpected overview counts: %#v", overview)
	}
	if overview.TotalMemory != 24576 || overview.AllocatedMemory != 9216 || overview.UsedMemory != 8280 {
		t.Fatalf("unexpected overview memory totals: %#v", overview)
	}
	if overview.SchedulableVGPUs != 10 || overview.AllocatedVGPUs != 2 {
		t.Fatalf("unexpected vGPU totals: %#v", overview)
	}
	if len(overview.Nodes) != 1 || overview.Nodes[0].NodeStatus != "Ready" {
		t.Fatalf("unexpected nodes: %#v", overview.Nodes)
	}

	card := overview.Nodes[0].GPUCards[0]
	if card.Index != 0 || card.MemoryUsed != 8280 || card.MemoryFree != 16296 {
		t.Fatalf("unexpected card: %#v", card)
	}
	if len(card.Allocations) != 2 {
		t.Fatalf("expected two card allocations, got %#v", card.Allocations)
	}

	platform := card.Allocations[0]
	if platform.Source != AllocationSourcePlatform || platform.ServiceID != "service-1" ||
		platform.AppID != "region-app-1" || platform.TenantID != "tenant-1" ||
		platform.ComponentName != "demo-cuda" || platform.ApplicationName != "demo-app" ||
		platform.TeamName != "default" || platform.ContainerName != "cuda" ||
		platform.MemoryAllocated != 1024 || platform.MemoryUsed != 860 {
		t.Fatalf("unexpected platform allocation: %#v", platform)
	}

	unknown := card.Allocations[1]
	if unknown.Source != AllocationSourceYAML || unknown.PodName != "manual-pod" ||
		unknown.Namespace != "external" || unknown.ContainerName != "engine" ||
		unknown.MemoryAllocated != 8192 || unknown.MemoryUsed != 6820 {
		t.Fatalf("unexpected unknown allocation: %#v", unknown)
	}
}

func TestGPUOverviewDoesNotUseAllocatedMemoryAsActualUsage(t *testing.T) {
	responses := map[string]string{
		"nodeGPUOverview": queryVector(),
		"hami_node_gpu_overview": queryVector(
			`{"metric":{"device_index":"0","device_memory_limit":"1024","device_type":"GPU","device_uuid":"GPU-1","node":"gpu-node"},"value":[1,"536870912"]}`,
		),
		"GPUDeviceMemoryLimit":             queryVector(),
		"hami_gpu_memory_limit_bytes":      queryVector(),
		"GPUDeviceMemoryAllocated":         queryVector(),
		"hami_gpu_memory_allocated_bytes":  queryVector(),
		"hami_host_gpu_memory_used_bytes":  queryVector(),
		"hami_vgpu_memory_allocated_bytes": queryVector(),
		"hami_vgpu_memory_used_bytes":      queryVector(),
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		fmt.Fprint(w, responses[r.URL.Query().Get("query")])
	}))
	t.Cleanup(server.Close)

	collector := NewCollector(fake.NewSimpleClientset(), prometheus.NewClient(server.URL))
	overview, err := collector.GetGPUOverview(context.Background())
	if err != nil {
		t.Fatalf("GetGPUOverview returned error: %v", err)
	}
	if overview.UsedMemory != 0 || overview.Nodes[0].GPUCards[0].MemoryUsed != 0 {
		t.Fatalf("allocated memory must not be reported as actual usage: %#v", overview)
	}
}

func TestGetComponentMemoryUsedSumsRunningPodUsage(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if query := r.URL.Query().Get("query"); query != "hami_vgpu_memory_used_bytes" {
			t.Fatalf("unexpected Prometheus query %q", query)
		}
		fmt.Fprint(w, queryVector(
			`{"metric":{"container":"main","device_uuid":"GPU-1","namespace":"default","node":"gpu-node","pod":"service-a-1","vdevice_index":"0"},"value":[1,"104857600"]}`,
			`{"metric":{"container":"worker","device_uuid":"GPU-1","namespace":"default","node":"gpu-node","pod":"service-a-2","vdevice_index":"0"},"value":[1,"209715200"]}`,
			`{"metric":{"container":"main","device_uuid":"GPU-1","namespace":"default","node":"gpu-node","pod":"service-b-1","vdevice_index":"0"},"value":[1,"419430400"]}`,
			`{"metric":{"container":"main","device_uuid":"GPU-1","namespace":"default","node":"gpu-node","pod":"service-alias-1","vdevice_index":"0"},"value":[1,"52428800"]}`,
		))
	}))
	t.Cleanup(server.Close)

	pods := []corev1.Pod{
		{ObjectMeta: metav1.ObjectMeta{Name: "service-a-1", Namespace: "default", Labels: map[string]string{"service_id": "service-a"}}},
		{ObjectMeta: metav1.ObjectMeta{Name: "service-a-2", Namespace: "default", Labels: map[string]string{"service_id": "service-a"}}},
		{ObjectMeta: metav1.ObjectMeta{Name: "service-b-1", Namespace: "default", Labels: map[string]string{"service_id": "service-b"}}},
		{ObjectMeta: metav1.ObjectMeta{Name: "service-alias-1", Namespace: "default", Labels: map[string]string{"service_id": "service-c", "service_alias": "gr-service-c"}}},
	}
	objects := make([]runtime.Object, 0, len(pods))
	for index := range pods {
		objects = append(objects, &pods[index])
	}

	collector := NewCollector(fake.NewSimpleClientset(objects...), prometheus.NewClient(server.URL))
	used, err := collector.GetComponentMemoryUsed(context.Background(), "service-a")
	if err != nil {
		t.Fatalf("GetComponentMemoryUsed returned error: %v", err)
	}
	if used != 300 {
		t.Fatalf("expected 300 MiB component usage, got %d", used)
	}

	used, err = collector.GetComponentMemoryUsed(context.Background(), "gr-service-c")
	if err != nil {
		t.Fatalf("GetComponentMemoryUsed by service alias returned error: %v", err)
	}
	if used != 50 {
		t.Fatalf("expected 50 MiB component usage by service alias, got %d", used)
	}
}

func TestGetNamespaceMemoryAllocated(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if query := r.URL.Query().Get("query"); query != "hami_vgpu_memory_allocated_bytes" {
			t.Fatalf("unexpected Prometheus query %q", query)
		}
		fmt.Fprint(w, queryVector(
			`{"metric":{"container_index":"0","device_uuid":"GPU-1","namespace":"team-a","node":"gpu-node","pod":"pod-a"},"value":[1,"1073741824"]}`,
			`{"metric":{"container_index":"0","device_uuid":"GPU-1","namespace":"team-a","node":"gpu-node","pod":"pod-b"},"value":[1,"2147483648"]}`,
			`{"metric":{"container_index":"0","device_uuid":"GPU-1","namespace":"team-b","node":"gpu-node","pod":"pod-c"},"value":[1,"4294967296"]}`,
		))
	}))
	t.Cleanup(server.Close)

	collector := NewCollector(fake.NewSimpleClientset(), prometheus.NewClient(server.URL))
	allocated, err := collector.GetNamespaceMemoryAllocated(context.Background())
	if err != nil {
		t.Fatalf("GetNamespaceMemoryAllocated returned error: %v", err)
	}
	if allocated["team-a"] != 3072 || allocated["team-b"] != 4096 {
		t.Fatalf("unexpected namespace allocations: %#v", allocated)
	}
}

func queryVector(items ...string) string {
	joined := ""
	for index, item := range items {
		if index > 0 {
			joined += ","
		}
		joined += item
	}
	return fmt.Sprintf(`{"status":"success","data":{"resultType":"vector","result":[%s]}}`, joined)
}
