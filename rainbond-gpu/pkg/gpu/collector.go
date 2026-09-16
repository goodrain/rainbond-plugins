package gpu

import (
	"context"
	"fmt"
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
	AnnotationHAMiRegister = "hami.io/node-nvidia-register" // HAMi GPU registration info
	AnnotationHAMiHandshake = "hami.io/node-handshake"
)

// GPUResourceInfo stores detected GPU resource keys for a node
type GPUResourceInfo struct {
	Vendor          string // e.g., "nvidia.com", "amd.com", "iluvatar.ai"
	GPUResource     string // e.g., "nvidia.com/gpu"
	VGPUResource    string // e.g., "nvidia.com/vgpu"
	MemoryResource  string // e.g., "nvidia.com/gpumem"
	CoresResource   string // e.g., "nvidia.com/gpucores"
}

type Collector struct {
	clientset  *kubernetes.Clientset
	promClient *prometheus.Client
}

func NewCollector(clientset *kubernetes.Clientset, promClient *prometheus.Client) *Collector {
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

// getGPUOverviewFromPrometheus collects GPU information from Prometheus
func (c *Collector) getGPUOverviewFromPrometheus(ctx context.Context) (*GPUOverview, error) {
	// Get physical GPU devices from Prometheus
	devicesByNode, err := c.promClient.GetPhysicalGPUs(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get physical GPUs from Prometheus: %w", err)
	}

	// Get allocation metrics (from HAMi)
	memoryLimits, _ := c.promClient.GetGPUDeviceMemoryLimit(ctx)
	memoryAllocated, _ := c.promClient.GetGPUDeviceMemoryAllocated(ctx)
	coreLimits, _ := c.promClient.GetGPUDeviceCoreLimit(ctx)
	coreAllocated, _ := c.promClient.GetGPUDeviceCoreAllocated(ctx)

	// Get real-time utilization metrics (from DCGM)
	dcgmMetrics, err := c.promClient.GetDCGMMetrics(ctx)
	hasDCGM := err == nil && len(dcgmMetrics) > 0

	overview := &GPUOverview{
		Nodes: make([]GPUNodeInfo, 0),
	}

	// Process each node's GPU devices
	for nodeID, devices := range devicesByNode {
		if len(devices) == 0 {
			continue
		}

		nodeInfo := GPUNodeInfo{
			NodeName:   nodeID,
			NodeStatus: "Ready", // We don't get node status from Prometheus, assume Ready
			GPUCards:   make([]GPUCard, 0),
		}

		// Count physical GPUs (by unique deviceuuid)
		nodeInfo.TotalGPUs = len(devices)

		var totalMemory int64
		var allocatedMemory int64
		var actualMemoryUsed int64
		var totalGPUUtil float64
		var gpuUtilCount int

		// Process each device
		for i, device := range devices {
			// Get device memory limit from additional metrics or use device's value
			deviceMemLimit := device.MemoryLimit
			if limit, ok := memoryLimits[device.DeviceUUID]; ok && limit > 0 {
				deviceMemLimit = limit
			}

			// Get device memory allocated from additional metrics or use device's value
			deviceMemAlloc := device.MemoryAllocated
			if alloc, ok := memoryAllocated[device.DeviceUUID]; ok {
				deviceMemAlloc = alloc
			}

			// Get device core limit and allocated
			deviceCoreLimit := device.CoreLimit
			if limit, ok := coreLimits[device.DeviceUUID]; ok {
				deviceCoreLimit = limit
			}

			deviceCoreAlloc := device.CoreAllocated
			if alloc, ok := coreAllocated[device.DeviceUUID]; ok {
				deviceCoreAlloc = alloc
			}

			// Get DCGM real-time metrics
			var dcgm prometheus.DCGMMetrics
			hasDCGMForDevice := false
			if hasDCGM {
				if m, ok := dcgmMetrics[device.DeviceUUID]; ok {
					dcgm = m
					hasDCGMForDevice = true
				}
			}

			// Calculate memory allocation utilization
			memUtilAlloc := 0.0
			if deviceMemLimit > 0 {
				memUtilAlloc = float64(deviceMemAlloc) / float64(deviceMemLimit) * 100
			}

			// Calculate actual memory utilization from DCGM
			memUtilActual := 0.0
			deviceMemUsed := deviceMemAlloc // Default to allocated if no DCGM
			if hasDCGMForDevice && deviceMemLimit > 0 {
				deviceMemUsed = dcgm.MemoryUsed
				memUtilActual = float64(dcgm.MemoryUsed) / float64(deviceMemLimit) * 100
			}

			// Create GPU card info
			gpuCard := GPUCard{
				Index:               i,
				Model:               device.DeviceType,
				UUID:                device.DeviceUUID,
				Memory:              deviceMemLimit,
				MemoryAllocated:     deviceMemAlloc,
				MemoryUsed:          deviceMemUsed,
				MemoryFree:          deviceMemLimit - deviceMemUsed,
				MemoryUtilAllocated: memUtilAlloc,
			}

			// Set GPU metrics from DCGM (real usage) or fall back to core allocation
			if hasDCGMForDevice {
				// Utilization metrics
				gpuCard.Utilization = dcgm.GPUUtilization
				gpuCard.MemoryUtilActual = memUtilActual
				gpuCard.MemoryBandwidthUtil = dcgm.MemoryUtilization
				gpuCard.EncoderUtilization = dcgm.EncoderUtilization
				gpuCard.DecoderUtilization = dcgm.DecoderUtilization

				// Temperature metrics
				gpuCard.Temperature = int(dcgm.GPUTemperature)
				gpuCard.MemoryTemperature = int(dcgm.MemoryTemperature)

				// Power metrics
				gpuCard.PowerUsage = dcgm.PowerUsage
				gpuCard.TotalEnergy = dcgm.TotalEnergyUsage

				// Clock frequencies
				gpuCard.SMClockMHz = dcgm.SMClockMHz
				gpuCard.MemClockMHz = dcgm.MemClockMHz

				// Advanced profiling metrics
				gpuCard.GraphicsEngineActive = dcgm.GraphicsEngineActive
				gpuCard.TensorCoreActive = dcgm.TensorCoreActive
				gpuCard.DRAMActive = dcgm.DRAMActive

				// PCIe metrics
				gpuCard.PCIeTxBytes = dcgm.PCIeTxBytes
				gpuCard.PCIeRxBytes = dcgm.PCIeRxBytes
				gpuCard.PCIeRetries = dcgm.PCIeRetries

				// Error metrics
				gpuCard.XIDErrors = dcgm.XIDErrors

				totalGPUUtil += dcgm.GPUUtilization
				gpuUtilCount++
			} else if deviceCoreLimit > 0 {
				// Fall back to core allocation as approximation
				gpuCard.Utilization = float64(deviceCoreAlloc) / float64(deviceCoreLimit) * 100
			}

			nodeInfo.GPUCards = append(nodeInfo.GPUCards, gpuCard)

			// Aggregate node-level stats
			totalMemory += deviceMemLimit
			allocatedMemory += deviceMemAlloc
			if hasDCGMForDevice {
				actualMemoryUsed += dcgm.MemoryUsed
			} else {
				actualMemoryUsed += deviceMemAlloc
			}
		}

		// Set node-level stats
		nodeInfo.TotalMemory = totalMemory
		nodeInfo.AllocatedMemory = allocatedMemory
		nodeInfo.UsedMemory = actualMemoryUsed                      // 实际使用的显存（来自 DCGM）
		nodeInfo.FreeMemory = totalMemory - allocatedMemory // Use allocated_memory for consistency
		nodeInfo.AllocatableGPUs = nodeInfo.TotalGPUs

		// Calculate allocated GPUs (count GPUs that have any allocation)
		allocatedGPUCount := 0
		for _, device := range devices {
			deviceMemAlloc := device.MemoryAllocated
			if alloc, ok := memoryAllocated[device.DeviceUUID]; ok {
				deviceMemAlloc = alloc
			}
			if deviceMemAlloc > 0 {
				allocatedGPUCount++
			}
		}
		nodeInfo.AllocatedGPUs = allocatedGPUCount

		// Calculate average utilization for the node (综合考虑GPU计算利用率和显存实际使用率)
		if gpuUtilCount > 0 {
			avgGPUUtil := totalGPUUtil / float64(gpuUtilCount)
			// 如果GPU计算利用率很低(<1%)但有显存实际使用，则使用显存实际使用率
			// 这样可以反映"GPU资源正在被使用"的情况（即使暂时不在计算）
			if avgGPUUtil < 1.0 && totalMemory > 0 && actualMemoryUsed > 0 {
				memActualUtil := float64(actualMemoryUsed) / float64(totalMemory) * 100 // DCGM实际使用率
				// 取GPU计算利用率和显存实际使用率中的较大值
				if memActualUtil > avgGPUUtil {
					nodeInfo.AverageUtil = memActualUtil
				} else {
					nodeInfo.AverageUtil = avgGPUUtil
				}
			} else {
				// GPU计算利用率>=1%时，或者没有显存实际使用数据，直接使用计算利用率
				nodeInfo.AverageUtil = avgGPUUtil
			}
		} else if totalMemory > 0 {
			// 没有DCGM数据时，fallback到显存分配率
			nodeInfo.AverageUtil = float64(allocatedMemory) / float64(totalMemory) * 100
		}

		// Get GPU model from first device
		if len(devices) > 0 {
			nodeInfo.GPUModel = devices[0].DeviceType
		}

		overview.Nodes = append(overview.Nodes, nodeInfo)

		// Aggregate cluster-wide statistics
		overview.TotalNodes++
		overview.TotalGPUs += nodeInfo.TotalGPUs
		overview.AllocatedGPUs += nodeInfo.AllocatedGPUs
		overview.TotalMemory += totalMemory
		overview.AllocatedMemory += allocatedMemory
		overview.UsedMemory += actualMemoryUsed // 汇总实际使用的显存
	}

	// Calculate derived values
	overview.FreeGPUs = overview.TotalGPUs - overview.AllocatedGPUs
	overview.FreeMemory = overview.TotalMemory - overview.AllocatedMemory

	if overview.TotalMemory > 0 {
		overview.MemoryUtilization = float64(overview.AllocatedMemory) / float64(overview.TotalMemory) * 100
	}

	// Calculate average utilization from all nodes
	if len(overview.Nodes) > 0 {
		totalUtil := 0.0
		for _, node := range overview.Nodes {
			totalUtil += node.AverageUtil
		}
		overview.AverageUtilization = totalUtil / float64(len(overview.Nodes))
	}

	return overview, nil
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
