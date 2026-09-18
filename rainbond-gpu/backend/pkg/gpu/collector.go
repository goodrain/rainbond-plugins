package gpu

import (
	"context"
	"fmt"
	"sort"
	"strconv"
	"strings"

	"github.com/rainbond/rainbond-gpu/pkg/prometheus"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const (
	// HAMi annotations
	AnnotationHAMiRegister  = "hami.io/node-nvidia-register" // HAMi GPU registration info
	AnnotationHAMiHandshake = "hami.io/node-handshake"
)

// GPUResourceInfo stores detected GPU resource keys for a node
type GPUResourceInfo struct {
	Vendor         string // e.g., "nvidia.com", "amd.com", "iluvatar.ai"
	GPUResource    string // e.g., "nvidia.com/gpu"
	VGPUResource   string // e.g., "nvidia.com/vgpu"
	MemoryResource string // e.g., "nvidia.com/gpumem"
	CoresResource  string // e.g., "nvidia.com/gpucores"
}

type Collector struct {
	clientset  kubernetes.Interface
	promClient *prometheus.Client
}

func NewCollector(clientset kubernetes.Interface, promClient *prometheus.Client) *Collector {
	return &Collector{
		clientset:  clientset,
		promClient: promClient,
	}
}

// GetGPUOverview collects GPU information from all nodes using Prometheus
func (c *Collector) GetGPUOverview(ctx context.Context) (*GPUOverview, error) {
	if c.promClient == nil {
		return nil, fmt.Errorf("prometheus client is not configured")
	}

	overview, err := c.getGPUOverviewFromPrometheus(ctx)
	if err != nil {
		return nil, err
	}

	// Get schedulable vGPUs and allocated vGPUs from Kubernetes resources
	schedulableVGPUs, allocatedVGPUs, err := c.getVGPUResources(ctx)
	if err != nil {
		// Log error but don't fail the entire request
		fmt.Printf("Warning: failed to get vGPU resources: %v\n", err)
	} else {
		overview.SchedulableVGPUs = schedulableVGPUs
		overview.AllocatedVGPUs = allocatedVGPUs
	}

	return overview, nil
}

// GetComponentMemoryUsed returns the current GPU memory used by all Pods of a
// Rainbond component. Component GPU configs historically use service_alias,
// while newer callers may use service_id, so both Pod labels are supported.
func (c *Collector) GetComponentMemoryUsed(ctx context.Context, componentID string) (int64, error) {
	if componentID == "" {
		return 0, fmt.Errorf("component ID is required")
	}
	if c.promClient == nil {
		return 0, fmt.Errorf("prometheus client is not configured")
	}
	if c.clientset == nil {
		return 0, fmt.Errorf("kubernetes client is not configured")
	}

	usages, err := c.promClient.GetVGPUUsage(ctx)
	if err != nil {
		return 0, fmt.Errorf("failed to get vGPU usage: %w", err)
	}
	pods, err := c.clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{})
	if err != nil {
		return 0, fmt.Errorf("failed to list pods: %w", err)
	}

	componentPods := make(map[string]struct{})
	for index := range pods.Items {
		pod := &pods.Items[index]
		if pod.Labels["service_id"] == componentID || pod.Labels["service_alias"] == componentID {
			componentPods[podKey(pod.Namespace, pod.Name)] = struct{}{}
		}
	}

	var memoryUsed int64
	for _, usage := range usages {
		if _, ok := componentPods[podKey(usage.Namespace, usage.PodName)]; ok {
			memoryUsed += usage.MemoryUsed
		}
	}
	return memoryUsed, nil
}

// GetNamespaceMemoryAllocated returns HAMi allocated GPU memory grouped by
// Kubernetes namespace. Values are MiB and represent allocation, not usage.
func (c *Collector) GetNamespaceMemoryAllocated(ctx context.Context) (map[string]int64, error) {
	if c.promClient == nil {
		return nil, fmt.Errorf("prometheus client is not configured")
	}

	allocations, err := c.promClient.GetVGPUAllocations(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get vGPU allocations: %w", err)
	}
	allocatedByNamespace := make(map[string]int64)
	for _, allocation := range allocations {
		allocatedByNamespace[allocation.Namespace] += allocation.MemoryAllocated
	}
	return allocatedByNamespace, nil
}

// getGPUOverviewFromPrometheus collects GPU information from Prometheus
func (c *Collector) getGPUOverviewFromPrometheus(ctx context.Context) (*GPUOverview, error) {
	devicesByNode, err := c.promClient.GetPhysicalGPUs(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get physical GPUs from Prometheus: %w", err)
	}

	memoryLimits, _ := c.promClient.GetGPUDeviceMemoryLimit(ctx)
	memoryAllocated, _ := c.promClient.GetGPUDeviceMemoryAllocated(ctx)
	memoryUsed, _ := c.promClient.GetGPUDeviceMemoryUsed(ctx)
	vgpuAllocations, _ := c.promClient.GetVGPUAllocations(ctx)
	vgpuUsages, _ := c.promClient.GetVGPUUsage(ctx)

	podsByKey, nodeStatuses := c.getClusterMetadata(ctx)
	allocationsByDevice := buildGPUAllocations(vgpuAllocations, vgpuUsages, podsByKey)

	overview := &GPUOverview{
		Nodes: make([]GPUNodeInfo, 0),
	}

	nodeNames := make([]string, 0, len(devicesByNode))
	for nodeName := range devicesByNode {
		nodeNames = append(nodeNames, nodeName)
	}
	sort.Strings(nodeNames)

	for _, nodeID := range nodeNames {
		devices := devicesByNode[nodeID]
		if len(devices) == 0 {
			continue
		}
		sort.SliceStable(devices, func(i, j int) bool {
			left, leftErr := strconv.Atoi(devices[i].DeviceIdx)
			right, rightErr := strconv.Atoi(devices[j].DeviceIdx)
			if leftErr == nil && rightErr == nil {
				return left < right
			}
			return devices[i].DeviceIdx < devices[j].DeviceIdx
		})

		nodeInfo := GPUNodeInfo{
			NodeName:        nodeID,
			NodeStatus:      nodeStatuses[nodeID],
			TotalGPUs:       len(devices),
			AllocatableGPUs: len(devices),
			GPUCards:        make([]GPUCard, 0, len(devices)),
		}
		if nodeInfo.NodeStatus == "" {
			nodeInfo.NodeStatus = "Unknown"
		}

		var totalMemory int64
		var allocatedMemory int64
		var actualMemoryUsed int64

		for i, device := range devices {
			deviceMemLimit := device.MemoryLimit
			if limit, ok := memoryLimits[device.DeviceUUID]; ok && limit > 0 {
				deviceMemLimit = limit
			}

			deviceMemAlloc := device.MemoryAllocated
			if alloc, ok := memoryAllocated[device.DeviceUUID]; ok {
				deviceMemAlloc = alloc
			}

			deviceMemUsed := memoryUsed[device.DeviceUUID]
			memUtilAllocated := 0.0
			memUtilActual := 0.0
			if deviceMemLimit > 0 {
				memUtilAllocated = float64(deviceMemAlloc) / float64(deviceMemLimit) * 100
				memUtilActual = float64(deviceMemUsed) / float64(deviceMemLimit) * 100
			}

			cardIndex := i
			if parsedIndex, parseErr := strconv.Atoi(device.DeviceIdx); parseErr == nil {
				cardIndex = parsedIndex
			}
			freeMemory := deviceMemLimit - deviceMemUsed
			if freeMemory < 0 {
				freeMemory = 0
			}
			gpuCard := GPUCard{
				Index:               cardIndex,
				Model:               device.DeviceType,
				UUID:                device.DeviceUUID,
				Memory:              deviceMemLimit,
				MemoryAllocated:     deviceMemAlloc,
				MemoryUsed:          deviceMemUsed,
				MemoryFree:          freeMemory,
				MemoryUtilAllocated: memUtilAllocated,
				MemoryUtilActual:    memUtilActual,
				Allocations:         allocationsByDevice[device.DeviceUUID],
			}
			nodeInfo.GPUCards = append(nodeInfo.GPUCards, gpuCard)

			totalMemory += deviceMemLimit
			allocatedMemory += deviceMemAlloc
			actualMemoryUsed += deviceMemUsed
			if deviceMemAlloc > 0 {
				nodeInfo.AllocatedGPUs++
			}
		}

		nodeInfo.TotalMemory = totalMemory
		nodeInfo.AllocatedMemory = allocatedMemory
		nodeInfo.UsedMemory = actualMemoryUsed
		nodeInfo.FreeMemory = totalMemory - actualMemoryUsed
		if nodeInfo.FreeMemory < 0 {
			nodeInfo.FreeMemory = 0
		}

		nodeInfo.GPUModel = devices[0].DeviceType

		overview.Nodes = append(overview.Nodes, nodeInfo)
		overview.TotalNodes++
		overview.TotalGPUs += nodeInfo.TotalGPUs
		overview.AllocatedGPUs += nodeInfo.AllocatedGPUs
		overview.TotalMemory += totalMemory
		overview.AllocatedMemory += allocatedMemory
		overview.UsedMemory += actualMemoryUsed
	}

	overview.FreeGPUs = overview.TotalGPUs - overview.AllocatedGPUs
	overview.FreeMemory = overview.TotalMemory - overview.UsedMemory
	if overview.FreeMemory < 0 {
		overview.FreeMemory = 0
	}

	if overview.TotalMemory > 0 {
		overview.MemoryUtilization = float64(overview.AllocatedMemory) / float64(overview.TotalMemory) * 100
		overview.AverageUtilization = float64(overview.UsedMemory) / float64(overview.TotalMemory) * 100
	}

	return overview, nil
}

func (c *Collector) getClusterMetadata(ctx context.Context) (map[string]*corev1.Pod, map[string]string) {
	podsByKey := make(map[string]*corev1.Pod)
	nodeStatuses := make(map[string]string)
	if c.clientset == nil {
		return podsByKey, nodeStatuses
	}

	nodes, err := c.clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err == nil {
		for index := range nodes.Items {
			node := &nodes.Items[index]
			nodeStatuses[node.Name] = kubernetesNodeStatus(node)
		}
	}

	pods, err := c.clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{})
	if err == nil {
		for index := range pods.Items {
			pod := &pods.Items[index]
			podsByKey[podKey(pod.Namespace, pod.Name)] = pod
		}
	}

	return podsByKey, nodeStatuses
}

func buildGPUAllocations(
	metrics []prometheus.VGPUAllocation,
	usages []prometheus.VGPUUsage,
	podsByKey map[string]*corev1.Pod,
) map[string][]GPUAllocation {
	usageByContainer := make(map[string]prometheus.VGPUUsage)
	for _, usage := range usages {
		key := allocationUsageKey(usage.Namespace, usage.PodName, usage.DeviceUUID, usage.ContainerName)
		current := usageByContainer[key]
		current.Namespace = usage.Namespace
		current.PodName = usage.PodName
		current.NodeName = usage.NodeName
		current.DeviceUUID = usage.DeviceUUID
		current.ContainerName = usage.ContainerName
		current.VDeviceIndex = usage.VDeviceIndex
		current.Zone = usage.Zone
		current.MemoryUsed += usage.MemoryUsed
		usageByContainer[key] = current
	}
	usageByPodDevice := make(map[string][]prometheus.VGPUUsage)
	for _, usage := range usageByContainer {
		key := allocationBaseKey(usage.Namespace, usage.PodName, usage.DeviceUUID)
		usageByPodDevice[key] = append(usageByPodDevice[key], usage)
	}

	allocationsByDevice := make(map[string][]GPUAllocation)
	for _, metric := range metrics {
		pod := podsByKey[podKey(metric.Namespace, metric.PodName)]
		containerName := podContainerName(pod, metric.ContainerIndex)
		usage, hasExactUsage := usageByContainer[allocationUsageKey(metric.Namespace, metric.PodName, metric.DeviceUUID, containerName)]
		if !hasExactUsage {
			candidates := usageByPodDevice[allocationBaseKey(metric.Namespace, metric.PodName, metric.DeviceUUID)]
			if len(candidates) == 1 {
				usage = candidates[0]
			}
		}
		if containerName == "" {
			containerName = usage.ContainerName
		}

		allocation := GPUAllocation{
			ID:              fmt.Sprintf("%s/%s/%s/%d", metric.Namespace, metric.PodName, metric.DeviceUUID, metric.ContainerIndex),
			Source:          AllocationSourceYAML,
			PodName:         metric.PodName,
			Namespace:       metric.Namespace,
			ContainerName:   containerName,
			VGPUSlice:       usage.VDeviceIndex,
			MemoryAllocated: metric.MemoryAllocated,
			MemoryUsed:      usage.MemoryUsed,
			InstanceName:    metric.PodName,
		}
		if pod != nil {
			allocation.TenantID = pod.Labels["tenant_id"]
			allocation.AppID = pod.Labels["app_id"]
			allocation.ServiceID = pod.Labels["service_id"]
			allocation.TeamName = pod.Labels["tenant_name"]
			allocation.TeamAlias = allocation.TeamName
			allocation.ApplicationName = pod.Labels["rainbond_app"]
			allocation.ComponentName = pod.Labels["service_alias"]
			if allocation.ComponentName == "" {
				allocation.ComponentName = pod.Labels["name"]
			}
			if allocation.ServiceID != "" {
				allocation.Source = AllocationSourcePlatform
			}
			if len(pod.OwnerReferences) > 0 {
				allocation.WorkloadKind = pod.OwnerReferences[0].Kind
				allocation.WorkloadName = pod.OwnerReferences[0].Name
			}
		}

		allocationsByDevice[metric.DeviceUUID] = append(allocationsByDevice[metric.DeviceUUID], allocation)
	}

	for deviceUUID := range allocationsByDevice {
		sort.SliceStable(allocationsByDevice[deviceUUID], func(i, j int) bool {
			left := allocationsByDevice[deviceUUID][i]
			right := allocationsByDevice[deviceUUID][j]
			if left.Namespace != right.Namespace {
				return left.Namespace < right.Namespace
			}
			if left.PodName != right.PodName {
				return left.PodName < right.PodName
			}
			return left.ContainerName < right.ContainerName
		})
	}

	return allocationsByDevice
}

func kubernetesNodeStatus(node *corev1.Node) string {
	for _, condition := range node.Status.Conditions {
		if condition.Type != corev1.NodeReady {
			continue
		}
		if condition.Status == corev1.ConditionTrue {
			return "Ready"
		}
		if condition.Status == corev1.ConditionFalse {
			return "NotReady"
		}
	}
	return "Unknown"
}

func podKey(namespace, name string) string {
	return namespace + "/" + name
}

func allocationUsageKey(namespace, podName, deviceUUID, containerName string) string {
	return allocationBaseKey(namespace, podName, deviceUUID) + "/" + containerName
}

func allocationBaseKey(namespace, podName, deviceUUID string) string {
	return namespace + "/" + podName + "/" + deviceUUID
}

func podContainerName(pod *corev1.Pod, containerIndex int) string {
	if pod == nil || containerIndex < 0 || containerIndex >= len(pod.Spec.Containers) {
		return ""
	}
	return pod.Spec.Containers[containerIndex].Name
}

// getVGPUResources gets the total schedulable and allocated vGPUs
func (c *Collector) getVGPUResources(ctx context.Context) (int, int, error) {
	nodes, err := c.clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return 0, 0, fmt.Errorf("failed to list nodes: %w", err)
	}

	pods, err := c.clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{
		FieldSelector: "status.phase=Running",
	})
	if err != nil {
		return 0, 0, fmt.Errorf("failed to list pods: %w", err)
	}

	totalSchedulableVGPUs := 0
	totalAllocatedVGPUs := 0

	// Get schedulable vGPUs from nodes
	for _, node := range nodes.Items {
		// Check if this is a GPU node
		if !c.isGPUNode(&node) {
			continue
		}

		// Detect GPU resources dynamically
		gpuResInfo := c.detectGPUResources(&node)

		// Get allocatable vGPU count from the node
		// Priority: vGPU resource > GPU resource
		if gpuResInfo.VGPUResource != "" {
			if qty, ok := node.Status.Allocatable[corev1.ResourceName(gpuResInfo.VGPUResource)]; ok {
				totalSchedulableVGPUs += int(qty.Value())
			}
		} else if gpuResInfo.GPUResource != "" {
			// If no vGPU resource, use GPU resource as fallback
			if qty, ok := node.Status.Allocatable[corev1.ResourceName(gpuResInfo.GPUResource)]; ok {
				totalSchedulableVGPUs += int(qty.Value())
			}
		}
	}

	// Get allocated vGPUs from running pods
	for _, pod := range pods.Items {
		// Get the node where this pod is running
		if pod.Spec.NodeName == "" {
			continue
		}

		// Find the node
		var podNode *corev1.Node
		for i := range nodes.Items {
			if nodes.Items[i].Name == pod.Spec.NodeName {
				podNode = &nodes.Items[i]
				break
			}
		}

		if podNode == nil || !c.isGPUNode(podNode) {
			continue
		}

		// Detect GPU resources for this node
		gpuResInfo := c.detectGPUResources(podNode)

		// Count vGPU requests from all containers
		for _, container := range pod.Spec.Containers {
			requests := container.Resources.Requests

			// Priority: vGPU resource > GPU resource
			if gpuResInfo.VGPUResource != "" {
				if qty, ok := requests[corev1.ResourceName(gpuResInfo.VGPUResource)]; ok {
					totalAllocatedVGPUs += int(qty.Value())
				}
			} else if gpuResInfo.GPUResource != "" {
				if qty, ok := requests[corev1.ResourceName(gpuResInfo.GPUResource)]; ok {
					totalAllocatedVGPUs += int(qty.Value())
				}
			}
		}
	}

	return totalSchedulableVGPUs, totalAllocatedVGPUs, nil
}

// GetGPUNodeInfo gets GPU information for a specific node
func (c *Collector) GetGPUNodeInfo(ctx context.Context, nodeName string) (*GPUNodeInfo, error) {
	node, err := c.clientset.CoreV1().Nodes().Get(ctx, nodeName, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get node: %w", err)
	}

	if !c.isGPUNode(node) {
		return nil, fmt.Errorf("node %s is not a GPU node", nodeName)
	}

	pods, err := c.clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{
		FieldSelector: fmt.Sprintf("spec.nodeName=%s,status.phase=Running", nodeName),
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list pods: %w", err)
	}

	nodeInfo := c.getGPUNodeInfo(node, pods.Items)
	return &nodeInfo, nil
}

// isGPURelatedResource checks if a resource type is GPU-related
func isGPURelatedResource(resourceType string) bool {
	resLower := strings.ToLower(resourceType)

	// GPU type keywords for different vendors
	// NVIDIA: gpu, vgpu
	// AMD: gpu
	// Cambricon (寒武纪): mlu, vmlu
	// Hygon (海光): dcu
	// Huawei (华为): npu
	// Iluvatar (天数智芯): gcu, vgpu
	gpuKeywords := []string{"gpu", "vgpu", "mlu", "vmlu", "dcu", "npu", "gcu"}

	for _, keyword := range gpuKeywords {
		if strings.Contains(resLower, keyword) {
			return true
		}
	}
	return false
}

// detectGPUResources dynamically detects GPU resource keys on a node
func (c *Collector) detectGPUResources(node *corev1.Node) *GPUResourceInfo {
	info := &GPUResourceInfo{}

	// Scan capacity and allocatable for GPU resources
	resources := make(map[string]bool)
	for resourceName := range node.Status.Capacity {
		resources[string(resourceName)] = true
	}
	for resourceName := range node.Status.Allocatable {
		resources[string(resourceName)] = true
	}

	// Find GPU-related resources
	for resourceName := range resources {
		resStr := string(resourceName)

		// Check for GPU resource patterns
		// Patterns: *.com/gpu, *.com/vgpu, *.ai/vgpu, etc.
		if strings.Contains(resStr, "/") {
			parts := strings.Split(resStr, "/")
			if len(parts) == 2 {
				vendor := parts[0]
				resourceType := parts[1]
				resTypeLower := strings.ToLower(resourceType)

				// Check if this is a GPU-related resource
				if !isGPURelatedResource(resourceType) {
					continue
				}

				if info.Vendor == "" {
					info.Vendor = vendor
				}

				// Categorize the resource
				// Priority: exact match > contains match
				switch resourceType {
				case "gpu":
					info.GPUResource = resStr
				case "vgpu", "vmlu":
					info.VGPUResource = resStr
				case "dcunum", "mlu", "dcu", "npu", "gcu":
					// These are count resources for different vendors
					if info.GPUResource == "" {
						info.GPUResource = resStr
					}
				default:
					// Check for memory-related resources
					// Patterns: gpumem, dcumem, mlu.smlu.vmemory, etc.
					if strings.Contains(resTypeLower, "mem") || strings.Contains(resTypeLower, "memory") {
						if info.MemoryResource == "" {
							info.MemoryResource = resStr
						}
					}

					// Check for cores/compute resources
					// Patterns: gpucores, dcucores, mlu.smlu.vcore, etc.
					if strings.Contains(resTypeLower, "core") {
						if info.CoresResource == "" {
							info.CoresResource = resStr
						}
					}

					// If not categorized yet but contains vgpu, treat as vGPU count
					if strings.Contains(resTypeLower, "vgpu") && info.VGPUResource == "" {
						info.VGPUResource = resStr
					}
				}
			}
		}
	}

	return info
}

// isGPUNode checks if a node has GPU resources
func (c *Collector) isGPUNode(node *corev1.Node) bool {
	// Check for HAMi handshake annotation
	if _, ok := node.Annotations[AnnotationHAMiHandshake]; ok {
		return true
	}

	// Check for HAMi register annotation
	if _, ok := node.Annotations[AnnotationHAMiRegister]; ok {
		return true
	}

	// Check for GPU resources in capacity using the same logic as detectGPUResources
	for resourceName := range node.Status.Capacity {
		if strings.Contains(string(resourceName), "/") {
			parts := strings.Split(string(resourceName), "/")
			if len(parts) == 2 {
				if isGPURelatedResource(parts[1]) {
					return true
				}
			}
		}
	}

	return false
}

// getGPUNodeInfo extracts GPU information from a node
func (c *Collector) getGPUNodeInfo(node *corev1.Node, pods []corev1.Pod) GPUNodeInfo {
	nodeInfo := GPUNodeInfo{
		NodeName:   node.Name,
		NodeStatus: c.getNodeStatus(node),
		GPUCards:   make([]GPUCard, 0),
	}

	// Detect GPU resources dynamically
	gpuResInfo := c.detectGPUResources(node)

	// Get GPU model from labels or annotations
	nodeInfo.GPUModel = c.getGPUModel(node)

	// Get total GPU count and memory
	totalGPUs, totalMemory := c.getGPUCapacity(node, gpuResInfo)
	nodeInfo.TotalGPUs = totalGPUs
	nodeInfo.TotalMemory = totalMemory
	nodeInfo.AllocatableGPUs = totalGPUs

	// Calculate allocated resources from pods
	allocatedGPUs, allocatedMemory := c.calculateAllocatedResources(pods, gpuResInfo)
	nodeInfo.AllocatedGPUs = allocatedGPUs
	nodeInfo.AllocatedMemory = allocatedMemory
	nodeInfo.FreeMemory = totalMemory - allocatedMemory

	// Calculate average utilization
	if totalMemory > 0 {
		nodeInfo.AverageUtil = float64(allocatedMemory) / float64(totalMemory) * 100
	}

	// Create GPU card information
	nodeInfo.GPUCards = c.createGPUCards(totalGPUs, totalMemory, allocatedMemory, nodeInfo.GPUModel)

	return nodeInfo
}

// getNodeStatus gets the node status
func (c *Collector) getNodeStatus(node *corev1.Node) string {
	for _, condition := range node.Status.Conditions {
		if condition.Type == corev1.NodeReady {
			if condition.Status == corev1.ConditionTrue {
				return "Ready"
			}
			return "NotReady"
		}
	}
	return "Unknown"
}

// getGPUModel extracts GPU model from node labels/annotations
func (c *Collector) getGPUModel(node *corev1.Node) string {
	// Try HAMi register annotation first (most accurate)
	// Format: "GPU-UUID,count,memory,percentage,MODEL_NAME,..."
	if registerInfo, ok := node.Annotations[AnnotationHAMiRegister]; ok {
		parts := strings.Split(registerInfo, ",")
		if len(parts) >= 5 {
			model := strings.TrimSpace(parts[4])
			if model != "" {
				return model
			}
		}
	}

	// Try labels with pattern: *.com/gpu.product or *.ai/gpu.product
	for key, value := range node.Labels {
		if strings.HasSuffix(key, "/gpu.product") ||
			strings.Contains(key, "gpu") && strings.Contains(key, "model") {
			return value
		}
	}

	// Try annotations with pattern: *.io/gpu-model
	for key, value := range node.Annotations {
		if strings.HasSuffix(key, "/gpu-model") {
			return value
		}
	}

	return "Unknown"
}

// getGPUCapacity gets total GPU count and memory from node capacity
func (c *Collector) getGPUCapacity(node *corev1.Node, gpuResInfo *GPUResourceInfo) (int, int64) {
	capacity := node.Status.Capacity
	allocatable := node.Status.Allocatable

	var gpuCount int
	var gpuMemory int64

	// Try to get GPU count from detected resources
	if gpuResInfo.GPUResource != "" {
		if qty, ok := capacity[corev1.ResourceName(gpuResInfo.GPUResource)]; ok {
			gpuCount = int(qty.Value())
		}
	}

	// Check for vGPU count (usually higher due to virtualization)
	if gpuResInfo.VGPUResource != "" {
		if qty, ok := allocatable[corev1.ResourceName(gpuResInfo.VGPUResource)]; ok {
			count := int(qty.Value())
			if count > gpuCount {
				gpuCount = count
			}
		}
	}

	// Try to get GPU memory from detected resources
	if gpuResInfo.MemoryResource != "" {
		if qty, ok := capacity[corev1.ResourceName(gpuResInfo.MemoryResource)]; ok {
			gpuMemory = qty.Value()
		}
	}

	// Try HAMi register annotation for accurate memory info
	// Format: "GPU-UUID,count,memory,percentage,MODEL_NAME,..."
	if gpuMemory == 0 {
		if registerInfo, ok := node.Annotations[AnnotationHAMiRegister]; ok {
			parts := strings.Split(registerInfo, ",")
			if len(parts) >= 3 {
				if mem, err := strconv.ParseInt(strings.TrimSpace(parts[2]), 10, 64); err == nil {
					gpuMemory = mem
				}
			}
		}
	}

	// If memory not found, try to get from labels with pattern *.com/gpu.memory
	if gpuMemory == 0 {
		for key, value := range node.Labels {
			if strings.HasSuffix(key, "/gpu.memory") {
				if mem, err := strconv.ParseInt(value, 10, 64); err == nil {
					gpuMemory = mem
					break
				}
			}
		}
	}

	// If still no memory info, estimate based on common GPU memory sizes
	if gpuMemory == 0 && gpuCount > 0 {
		// Default to 16GB per GPU if not specified
		gpuMemory = int64(gpuCount) * 16 * 1024 // 16GB in MiB
	}

	return gpuCount, gpuMemory
}

// calculateAllocatedResources calculates allocated GPU resources from pods
func (c *Collector) calculateAllocatedResources(pods []corev1.Pod, gpuResInfo *GPUResourceInfo) (int, int64) {
	var allocatedGPUs int
	var allocatedMemory int64

	for _, pod := range pods {
		for _, container := range pod.Spec.Containers {
			requests := container.Resources.Requests

			// Count GPU requests using detected resource keys
			if gpuResInfo.GPUResource != "" {
				if qty, ok := requests[corev1.ResourceName(gpuResInfo.GPUResource)]; ok {
					allocatedGPUs += int(qty.Value())
				}
			}

			if gpuResInfo.VGPUResource != "" {
				if qty, ok := requests[corev1.ResourceName(gpuResInfo.VGPUResource)]; ok {
					allocatedGPUs += int(qty.Value())
				}
			}

			// Count memory requests using detected resource keys
			if gpuResInfo.MemoryResource != "" {
				if qty, ok := requests[corev1.ResourceName(gpuResInfo.MemoryResource)]; ok {
					allocatedMemory += qty.Value()
				}
			}

			// Also check for any other GPU-related memory resources
			for resourceName, qty := range requests {
				resStr := string(resourceName)
				if strings.Contains(resStr, "gpumem") {
					allocatedMemory += qty.Value()
				}
			}
		}
	}

	return allocatedGPUs, allocatedMemory
}

// createGPUCards creates GPU card information
func (c *Collector) createGPUCards(totalGPUs int, totalMemory, allocatedMemory int64, model string) []GPUCard {
	cards := make([]GPUCard, totalGPUs)

	memoryPerGPU := int64(0)
	if totalGPUs > 0 {
		memoryPerGPU = totalMemory / int64(totalGPUs)
	}

	allocatedPerGPU := int64(0)
	if totalGPUs > 0 {
		allocatedPerGPU = allocatedMemory / int64(totalGPUs)
	}

	for i := 0; i < totalGPUs; i++ {
		memAllocated := allocatedPerGPU
		if i == 0 && allocatedMemory > 0 {
			// Put any remainder on the first GPU
			memAllocated = allocatedMemory - (allocatedPerGPU * int64(totalGPUs-1))
		}

		memUtilAlloc := 0.0
		if memoryPerGPU > 0 {
			memUtilAlloc = float64(memAllocated) / float64(memoryPerGPU) * 100
		}

		cards[i] = GPUCard{
			Index:               i,
			Model:               model,
			Memory:              memoryPerGPU,
			MemoryAllocated:     memAllocated,
			MemoryUsed:          memAllocated, // Default to allocated if no real-time data
			MemoryFree:          memoryPerGPU - memAllocated,
			Utilization:         memUtilAlloc, // Use memory allocation as approximation
			MemoryUtilAllocated: memUtilAlloc,
		}
	}

	return cards
}

// GetPodGPUUsage gets GPU usage information for all pods
func (c *Collector) GetPodGPUUsage(ctx context.Context) ([]PodGPUUsage, error) {
	pods, err := c.clientset.CoreV1().Pods("").List(ctx, metav1.ListOptions{
		FieldSelector: "status.phase=Running",
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list pods: %w", err)
	}

	var podUsages []PodGPUUsage

	for _, pod := range pods.Items {
		usage := c.getPodGPUUsage(&pod)
		if usage.GPUMemory > 0 {
			podUsages = append(podUsages, usage)
		}
	}

	return podUsages, nil
}

// getPodGPUUsage calculates GPU usage for a single pod
func (c *Collector) getPodGPUUsage(pod *corev1.Pod) PodGPUUsage {
	usage := PodGPUUsage{
		PodName:      pod.Name,
		PodNamespace: pod.Namespace,
		NodeName:     pod.Spec.NodeName,
	}

	for _, container := range pod.Spec.Containers {
		requests := container.Resources.Requests

		// Dynamically detect GPU resources
		for resourceName, qty := range requests {
			resStr := string(resourceName)
			resLower := strings.ToLower(resStr)

			// Check for GPU memory resources
			if strings.Contains(resLower, "gpumem") {
				usage.GPUMemory += qty.Value()
			}

			// Check for GPU cores resources
			if strings.Contains(resLower, "gpucores") {
				usage.GPUCores += qty.Value()
			}
		}
	}

	return usage
}

// parseQuantity safely parses a resource quantity
func parseQuantity(value string) int64 {
	qty, err := resource.ParseQuantity(value)
	if err != nil {
		return 0
	}
	return qty.Value()
}

// GetAvailableGPUTypes detects all GPU types available in the cluster
func (c *Collector) GetAvailableGPUTypes(ctx context.Context) (map[string]AvailableGPUType, error) {
	nodes, err := c.clientset.CoreV1().Nodes().List(ctx, metav1.ListOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to list nodes: %w", err)
	}

	gpuTypes := make(map[string]AvailableGPUType)

	for _, node := range nodes.Items {
		// Scan node capacity for GPU resources
		for resourceName, qty := range node.Status.Capacity {
			resStr := string(resourceName)

			// Check if this is a GPU-related resource
			if !isGPURelatedResource(resStr) {
				continue
			}

			// Skip memory and cores resources, only count GPU devices
			if strings.Contains(strings.ToLower(resStr), "mem") ||
				strings.Contains(strings.ToLower(resStr), "core") {
				continue
			}

			// Add or update the GPU type
			if existing, ok := gpuTypes[resStr]; ok {
				existing.TotalCapacity += qty.Value()
				gpuTypes[resStr] = existing
			} else {
				gpuTypes[resStr] = AvailableGPUType{
					ResourceName:  resStr,
					VendorName:    extractVendorName(resStr),
					TotalCapacity: qty.Value(),
					Description:   generateGPUDescription(resStr),
				}
			}
		}
	}

	return gpuTypes, nil
}

// extractVendorName extracts vendor name from resource name
func extractVendorName(resourceName string) string {
	parts := strings.Split(resourceName, "/")
	if len(parts) < 2 {
		return "Unknown"
	}

	domain := parts[0]
	switch {
	case strings.Contains(domain, "nvidia"):
		return "NVIDIA"
	case strings.Contains(domain, "amd"):
		return "AMD"
	case strings.Contains(domain, "cambricon"):
		return "Cambricon (寒武纪)"
	case strings.Contains(domain, "hygon"):
		return "Hygon (海光)"
	case strings.Contains(domain, "huawei"):
		return "Huawei (华为昇腾)"
	case strings.Contains(domain, "iluvatar"):
		return "Iluvatar (天数智芯)"
	default:
		return domain
	}
}

// generateGPUDescription generates human-readable description for GPU type
func generateGPUDescription(resourceName string) string {
	parts := strings.Split(resourceName, "/")
	if len(parts) < 2 {
		return resourceName
	}

	resourceType := parts[1]
	vendor := extractVendorName(resourceName)

	switch {
	case strings.Contains(resourceType, "vgpu"):
		return fmt.Sprintf("%s Virtual GPU", vendor)
	case strings.Contains(resourceType, "vmlu"):
		return fmt.Sprintf("%s Virtual MLU", vendor)
	case strings.Contains(resourceType, "dcunum"):
		return fmt.Sprintf("%s DCU", vendor)
	case strings.Contains(resourceType, "npu"):
		return fmt.Sprintf("%s NPU", vendor)
	case strings.Contains(resourceType, "gpu"):
		return fmt.Sprintf("%s GPU", vendor)
	default:
		return fmt.Sprintf("%s %s", vendor, resourceType)
	}
}

// AvailableGPUType represents a GPU type available in the cluster
type AvailableGPUType struct {
	ResourceName  string
	VendorName    string
	TotalCapacity int64
	Description   string
}
