package prometheus

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestGetPhysicalGPUsFallsBackToHAMiV29Overview(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"nodeGPUOverview":        queryResult(nil),
		"hami_node_gpu_overview": queryResult([]string{`{"metric":{"__name__":"hami_node_gpu_overview","device_cores":"0","device_index":"0","device_memory_limit":"24576","device_type":"NVIDIA GeForce RTX 3090","device_uuid":"GPU-8492f0fa","node":"192.166.102.15","shared_containers":"0","zone":"vGPU"},"value":[1782294416.774,"0"]}`}),
	})

	devicesByNode, err := client.GetPhysicalGPUs(context.Background())
	if err != nil {
		t.Fatalf("GetPhysicalGPUs returned error: %v", err)
	}

	devices := devicesByNode["192.166.102.15"]
	if len(devices) != 1 {
		t.Fatalf("expected one HAMi v2.9 GPU device, got %#v", devicesByNode)
	}

	device := devices[0]
	if device.DeviceIdx != "0" ||
		device.DeviceUUID != "GPU-8492f0fa" ||
		device.NodeID != "192.166.102.15" ||
		device.DeviceType != "NVIDIA GeForce RTX 3090" ||
		device.Zone != "vGPU" {
		t.Fatalf("unexpected device identity: %#v", device)
	}
	if device.MemoryLimit != 24576 {
		t.Fatalf("expected memory limit 24576 MiB, got %d", device.MemoryLimit)
	}
	if device.CoreAllocated != 0 {
		t.Fatalf("expected allocated core ratio 0, got %d", device.CoreAllocated)
	}
	if device.SharedNum != 0 {
		t.Fatalf("expected shared count 0, got %d", device.SharedNum)
	}
}

func TestHAMiV29DeviceMetricFallbacks(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"GPUDeviceMemoryLimit":            queryResult(nil),
		"hami_gpu_memory_limit_bytes":     queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"25769803776"]}`}),
		"GPUDeviceMemoryAllocated":        queryResult(nil),
		"hami_gpu_memory_allocated_bytes": queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"1048576"]}`}),
		"GPUDeviceCoreLimit":              queryResult(nil),
		"hami_gpu_core_limit_ratio":       queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"100"]}`}),
		"GPUDeviceCoreAllocated":          queryResult(nil),
		"hami_gpu_core_allocated_ratio":   queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"25"]}`}),
	})

	memoryLimits, err := client.GetGPUDeviceMemoryLimit(context.Background())
	if err != nil {
		t.Fatalf("GetGPUDeviceMemoryLimit returned error: %v", err)
	}
	if got := memoryLimits["GPU-8492f0fa"]; got != 24576 {
		t.Fatalf("expected memory limit 24576 MiB, got %d", got)
	}

	memoryAllocated, err := client.GetGPUDeviceMemoryAllocated(context.Background())
	if err != nil {
		t.Fatalf("GetGPUDeviceMemoryAllocated returned error: %v", err)
	}
	if got := memoryAllocated["GPU-8492f0fa"]; got != 1 {
		t.Fatalf("expected memory allocated 1 MiB, got %d", got)
	}

	coreLimits, err := client.GetGPUDeviceCoreLimit(context.Background())
	if err != nil {
		t.Fatalf("GetGPUDeviceCoreLimit returned error: %v", err)
	}
	if got := coreLimits["GPU-8492f0fa"]; got != 100 {
		t.Fatalf("expected core limit 100, got %d", got)
	}

	coreAllocated, err := client.GetGPUDeviceCoreAllocated(context.Background())
	if err != nil {
		t.Fatalf("GetGPUDeviceCoreAllocated returned error: %v", err)
	}
	if got := coreAllocated["GPU-8492f0fa"]; got != 25 {
		t.Fatalf("expected core allocated 25, got %d", got)
	}
}

func TestHAMiHostMetricFallbacksForRealtimeUsage(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"DCGM_FI_DEV_GPU_UTIL":            queryResult(nil),
		"hami_host_gpu_utilization_ratio": queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"37"]}`}),
		"DCGM_FI_DEV_FB_USED":             queryResult(nil),
		"hami_host_gpu_memory_used_bytes": queryResult([]string{`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"485228544"]}`}),
	})

	utilization, err := client.GetDCGMGPUUtilization(context.Background())
	if err != nil {
		t.Fatalf("GetDCGMGPUUtilization returned error: %v", err)
	}
	if got := utilization["GPU-8492f0fa"]; got != 37 {
		t.Fatalf("expected utilization 37, got %v", got)
	}

	memoryUsed, err := client.GetDCGMFramebufferUsed(context.Background())
	if err != nil {
		t.Fatalf("GetDCGMFramebufferUsed returned error: %v", err)
	}
	if got := memoryUsed["GPU-8492f0fa"]; got != 462 {
		t.Fatalf("expected memory used 462 MiB, got %d", got)
	}
}

func TestGetGPUDeviceMemoryUsedUsesHAMiHostMetric(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"hami_host_gpu_memory_used_bytes": queryResult([]string{
			`{"metric":{"device_uuid":"GPU-8492f0fa"},"value":[1782294423.241,"8682471424"]}`,
		}),
	})

	memoryUsed, err := client.GetGPUDeviceMemoryUsed(context.Background())
	if err != nil {
		t.Fatalf("GetGPUDeviceMemoryUsed returned error: %v", err)
	}
	if got := memoryUsed["GPU-8492f0fa"]; got != 8280 {
		t.Fatalf("expected memory used 8280 MiB, got %d", got)
	}
}

func TestGetVGPUAllocations(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"hami_vgpu_memory_allocated_bytes": queryResult([]string{
			`{"metric":{"container_index":"0","device_uuid":"GPU-8492f0fa","namespace":"default","node":"192.166.102.15","pod":"demo-cuda-abc","zone":"vGPU"},"value":[1782294423.241,"1073741824"]}`,
			`{"metric":{"container_index":"1","device_uuid":"GPU-8492f0fa","namespace":"external","node":"192.166.102.15","pod":"manual-pod","zone":"vGPU"},"value":[1782294423.241,"8589934592"]}`,
		}),
	})

	allocations, err := client.GetVGPUAllocations(context.Background())
	if err != nil {
		t.Fatalf("GetVGPUAllocations returned error: %v", err)
	}
	if len(allocations) != 2 {
		t.Fatalf("expected two allocations, got %#v", allocations)
	}
	if got := allocations[0]; got.ContainerIndex != 0 || got.DeviceUUID != "GPU-8492f0fa" ||
		got.Namespace != "default" || got.PodName != "demo-cuda-abc" ||
		got.NodeName != "192.166.102.15" || got.MemoryAllocated != 1024 {
		t.Fatalf("unexpected first allocation: %#v", got)
	}
	if got := allocations[1].MemoryAllocated; got != 8192 {
		t.Fatalf("expected second allocation to be 8192 MiB, got %d", got)
	}
}

func TestGetVGPUUsage(t *testing.T) {
	client := newTestClient(t, map[string]string{
		"hami_vgpu_memory_used_bytes": queryResult([]string{
			`{"metric":{"container":"cuda","device_uuid":"GPU-8492f0fa","namespace":"default","node":"192.166.102.15","pod":"demo-cuda-abc","vdevice_index":"0","zone":"vGPU"},"value":[1782294423.241,"901907456"]}`,
		}),
	})

	usages, err := client.GetVGPUUsage(context.Background())
	if err != nil {
		t.Fatalf("GetVGPUUsage returned error: %v", err)
	}
	if len(usages) != 1 {
		t.Fatalf("expected one usage, got %#v", usages)
	}
	got := usages[0]
	if got.ContainerName != "cuda" || got.DeviceUUID != "GPU-8492f0fa" ||
		got.Namespace != "default" || got.PodName != "demo-cuda-abc" ||
		got.VDeviceIndex != "0" || got.MemoryUsed != 860 {
		t.Fatalf("unexpected usage: %#v", got)
	}
}

func newTestClient(t *testing.T, responses map[string]string) *Client {
	t.Helper()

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

	return NewClient(server.URL)
}

func queryResult(items []string) string {
	results := ""
	for i, item := range items {
		if i > 0 {
			results += ","
		}
		results += item
	}
	return fmt.Sprintf(`{"status":"success","data":{"resultType":"vector","result":[%s]}}`, results)
}
