package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/rainbond/rainbond-gpu/internal/database"
	"github.com/rainbond/rainbond-gpu/internal/models"
	"github.com/rainbond/rainbond-gpu/pkg/gpu"
	"gorm.io/gorm"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"
)

const (
	// ResourceQuota name managed by this system
	ManagedResourceQuotaName = "rainbond-gpu-quota"
	ManagedByLabel           = "rainbond-gpu-manager"
)

type QuotaService struct {
	db           *gorm.DB
	k8sClient    *kubernetes.Clientset
	gpuCollector *gpu.Collector
}

func NewQuotaService(k8sClient *kubernetes.Clientset, gpuCollector *gpu.Collector) *QuotaService {
	return &QuotaService{
		db:           database.GetDB(),
		k8sClient:    k8sClient,
		gpuCollector: gpuCollector,
	}
}

// CreateQuota creates a new GPU quota for a namespace and syncs to K8s ResourceQuota
func (s *QuotaService) CreateQuota(req *models.QuotaCreateRequest) (*models.NamespaceGPUQuota, error) {
	// Validate namespace exists
	if s.k8sClient != nil {
		_, err := s.k8sClient.CoreV1().Namespaces().Get(context.Background(), req.Namespace, metav1.GetOptions{})
		if err != nil {
			return nil, fmt.Errorf("namespace %s not found: %w", req.Namespace, err)
		}
	}

	quota := &models.NamespaceGPUQuota{
		Namespace:   req.Namespace,
		Quotas:      req.Quotas,
		Description: req.Description,
		CreatedBy:   req.CreatedBy,
		Enabled:     true,
	}

	// Save to database
	if err := s.db.Create(quota).Error; err != nil {
		return nil, fmt.Errorf("failed to create quota: %w", err)
	}

	// Sync to Kubernetes ResourceQuota
	if s.k8sClient != nil {
		if err := s.syncToK8sResourceQuota(quota); err != nil {
			// Log error but don't fail the operation
			fmt.Printf("Warning: failed to sync quota to K8s ResourceQuota: %v\n", err)
		}
	}

	return quota, nil
}

// GetQuota gets a quota by namespace
func (s *QuotaService) GetQuota(namespace string) (*models.NamespaceGPUQuota, error) {
	var quota models.NamespaceGPUQuota
	if err := s.db.Where("namespace = ?", namespace).First(&quota).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("quota not found for namespace %s", namespace)
		}
		return nil, err
	}
	return &quota, nil
}

// ListQuotas lists all quotas with optional filters
func (s *QuotaService) ListQuotas(enabled *bool) ([]models.NamespaceGPUQuota, error) {
	var quotas []models.NamespaceGPUQuota
	query := s.db

	if enabled != nil {
		query = query.Where("enabled = ?", *enabled)
	}

	if err := query.Order("namespace").Find(&quotas).Error; err != nil {
		return nil, err
	}

	return quotas, nil
}

// UpdateQuota updates an existing quota and syncs to K8s ResourceQuota
func (s *QuotaService) UpdateQuota(namespace string, req *models.QuotaUpdateRequest) (*models.NamespaceGPUQuota, error) {
	var quota models.NamespaceGPUQuota
	if err := s.db.Where("namespace = ?", namespace).First(&quota).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			return nil, fmt.Errorf("quota not found for namespace %s", namespace)
		}
		return nil, err
	}

	updates := make(map[string]interface{})
	if req.Quotas != nil {
		updates["quotas"] = *req.Quotas
	}
	if req.Enabled != nil {
		updates["enabled"] = *req.Enabled
	}
	if req.Description != nil {
		updates["description"] = *req.Description
	}
	if req.UpdatedBy != "" {
		updates["updated_by"] = req.UpdatedBy
	}

	if err := s.db.Model(&quota).Updates(updates).Error; err != nil {
		return nil, err
	}

	// Reload to get updated values
	if err := s.db.Where("namespace = ?", namespace).First(&quota).Error; err != nil {
		return nil, err
	}

	// Sync to Kubernetes ResourceQuota
	if s.k8sClient != nil {
		if quota.Enabled {
			if err := s.syncToK8sResourceQuota(&quota); err != nil {
				fmt.Printf("Warning: failed to sync quota to K8s ResourceQuota: %v\n", err)
			}
		} else {
			// If disabled, delete the K8s ResourceQuota
			if err := s.deleteK8sResourceQuota(namespace); err != nil {
				fmt.Printf("Warning: failed to delete K8s ResourceQuota: %v\n", err)
			}
		}
	}

	return &quota, nil
}

// DeleteQuota deletes a quota and its K8s ResourceQuota
func (s *QuotaService) DeleteQuota(namespace string) error {
	result := s.db.Where("namespace = ?", namespace).Delete(&models.NamespaceGPUQuota{})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected == 0 {
		return fmt.Errorf("quota not found for namespace %s", namespace)
	}

	// Delete K8s ResourceQuota
	if s.k8sClient != nil {
		if err := s.deleteK8sResourceQuota(namespace); err != nil {
			fmt.Printf("Warning: failed to delete K8s ResourceQuota: %v\n", err)
		}
	}

	return nil
}

// GetQuotaUsage gets current GPU usage for a namespace with quota information
func (s *QuotaService) GetQuotaUsage(namespace string) (*models.QuotaUsage, error) {
	// Get quota configuration
	var quota models.NamespaceGPUQuota
	quotaExists := true
	if err := s.db.Where("namespace = ?", namespace).First(&quota).Error; err != nil {
		if err == gorm.ErrRecordNotFound {
			quotaExists = false
			// Use default empty quota
			quota = models.NamespaceGPUQuota{
				Namespace: namespace,
				Quotas:    make(models.GPUTypeQuotas),
				Enabled:   false,
			}
		} else {
			return nil, err
		}
	}

	// If quota is not enabled, return early without calculating usage
	if !quota.Enabled || !quotaExists {
		return &models.QuotaUsage{
			Namespace:    namespace,
			GPUTypeUsage: nil,
			Enabled:      false,
		}, nil
	}

	// Calculate current usage from Prometheus (includes exclusive mode)
	usageByType, err := s.calculateNamespaceUsageFromPrometheus(namespace)
	if err != nil {
		// Fallback to Kubernetes API if Prometheus is not available
		usageByType, err = s.calculateNamespaceUsageByType(namespace)
		if err != nil {
			return nil, err
		}
	}

	// Build usage report for each configured GPU type
	var gpuTypeUsages []models.GPUTypeUsage
	for resourceName, limit := range quota.Quotas {
		usage := usageByType[resourceName] // Get actual usage (will be zero if not used)

		typeUsage := models.GPUTypeUsage{
			ResourceName: resourceName,
			MemoryUsed:   usage.MemoryUsed,
			MemoryLimit:  limit.MemoryLimit,
		}

		// Calculate utilization
		if limit.MemoryLimit > 0 {
			typeUsage.MemoryUtilization = float64(usage.MemoryUsed) / float64(limit.MemoryLimit) * 100
		}

		// Check if over quota
		if limit.MemoryLimit > 0 && usage.MemoryUsed > limit.MemoryLimit {
			typeUsage.IsOverQuota = true
		}

		gpuTypeUsages = append(gpuTypeUsages, typeUsage)
	}

	return &models.QuotaUsage{
		Namespace:    namespace,
		GPUTypeUsage: gpuTypeUsages,
		Enabled:      true,
	}, nil
}

// ListQuotaUsages lists quota usage for all namespaces with quotas
func (s *QuotaService) ListQuotaUsages() ([]models.QuotaUsage, error) {
	// Get all quotas
	quotas, err := s.ListQuotas(nil)
	if err != nil {
		return nil, err
	}

	usages := make([]models.QuotaUsage, 0, len(quotas))
	for _, quota := range quotas {
		usage, err := s.GetQuotaUsage(quota.Namespace)
		if err != nil {
			// Log error but continue
			continue
		}
		usages = append(usages, *usage)
	}

	return usages, nil
}

// ListRainbondNamespaceQuotas lists quotas for namespaces with label app.kubernetes.io/managed-by=rainbond
func (s *QuotaService) ListRainbondNamespaceQuotas() ([]models.NamespaceGPUQuota, error) {
	if s.k8sClient == nil {
		return nil, fmt.Errorf("kubernetes client not available")
	}

	// Get all namespaces with the rainbond label
	namespaces, err := s.k8sClient.CoreV1().Namespaces().List(context.Background(), metav1.ListOptions{
		LabelSelector: "app.kubernetes.io/managed-by=rainbond",
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list namespaces: %w", err)
	}

	// Build a map of namespace names
	nsMap := make(map[string]bool)
	for _, ns := range namespaces.Items {
		nsMap[ns.Name] = true
	}

	// Get all quotas
	allQuotas, err := s.ListQuotas(nil)
	if err != nil {
		return nil, err
	}

	// Filter quotas for rainbond namespaces
	var result []models.NamespaceGPUQuota
	rainbondNsWithQuota := make(map[string]bool)

	for _, quota := range allQuotas {
		if nsMap[quota.Namespace] {
			result = append(result, quota)
			rainbondNsWithQuota[quota.Namespace] = true
		}
	}

	// Add empty quota entries for rainbond namespaces without quota
	for nsName := range nsMap {
		if !rainbondNsWithQuota[nsName] {
			result = append(result, models.NamespaceGPUQuota{
				Namespace: nsName,
				Quotas:    make(models.GPUTypeQuotas),
				Enabled:   false,
			})
		}
	}

	if s.gpuCollector != nil {
		allocatedByNamespace, allocationErr := s.gpuCollector.GetNamespaceMemoryAllocated(context.Background())
		if allocationErr != nil {
			fmt.Printf("Warning: failed to get namespace GPU memory allocations: %v\n", allocationErr)
		} else {
			applyNamespaceAllocations(result, allocatedByNamespace)
		}
	}

	return result, nil
}

func applyNamespaceAllocations(quotas []models.NamespaceGPUQuota, allocatedByNamespace map[string]int64) {
	for index := range quotas {
		memoryAllocated := allocatedByNamespace[quotas[index].Namespace]
		if memoryAllocated <= 0 {
			continue
		}
		if quotas[index].Quotas == nil {
			quotas[index].Quotas = make(models.GPUTypeQuotas)
		}

		limit := quotas[index].Quotas["nvidia.com/gpu"]
		limit.MemoryAllocated = memoryAllocated
		quotas[index].Quotas["nvidia.com/gpu"] = limit
	}
}

// GPUTypeUsageInfo holds usage information for a GPU type
type GPUTypeUsageInfo struct {
	MemoryUsed int64
}

// calculateNamespaceUsageFromPrometheus calculates GPU usage from Prometheus metrics
// This includes support for exclusive mode where pods only request GPU count but not memory
func (s *QuotaService) calculateNamespaceUsageFromPrometheus(namespace string) (map[string]GPUTypeUsageInfo, error) {
	if s.gpuCollector == nil {
		return nil, fmt.Errorf("gpu collector not available")
	}

	ctx := context.Background()

	// Get GPU overview from Prometheus to get GPU memory per card
	overview, err := s.gpuCollector.GetGPUOverview(ctx)
	if err != nil {
		return nil, fmt.Errorf("failed to get GPU overview: %w", err)
	}

	// Build a map of GPU type to average memory per card
	gpuTypeMemory := make(map[string]int64)
	gpuTypeCount := make(map[string]int)

	for _, node := range overview.Nodes {
		for _, card := range node.GPUCards {
			// Determine GPU type from card model
			// For now, we'll use a simple heuristic
			var gpuType string
			if strings.Contains(strings.ToLower(card.Model), "nvidia") || strings.Contains(strings.ToLower(card.Model), "tesla") {
				gpuType = "nvidia.com/gpu"
			} else {
				gpuType = "nvidia.com/gpu" // Default fallback
			}

			if card.Memory > 0 {
				gpuTypeMemory[gpuType] += card.Memory
				gpuTypeCount[gpuType]++
			}
		}
	}

	// Calculate average memory per GPU type
	avgMemoryPerType := make(map[string]int64)
	for gpuType, totalMem := range gpuTypeMemory {
		if count := gpuTypeCount[gpuType]; count > 0 {
			avgMemoryPerType[gpuType] = totalMem / int64(count)
		}
	}

	// Get all pods in the namespace
	pods, err := s.k8sClient.CoreV1().Pods(namespace).List(ctx, metav1.ListOptions{
		FieldSelector: "status.phase=Running",
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list pods: %w", err)
	}

	// Calculate memory usage by GPU type
	usageByType := make(map[string]GPUTypeUsageInfo)

	for _, pod := range pods.Items {
		for _, container := range pod.Spec.Containers {
			requests := container.Resources.Requests

			// First, check for explicit GPU memory resources
			for resourceName, qty := range requests {
				resStr := string(resourceName)

				if isGPUMemoryResource(resStr) {
					gpuResName := matchMemoryToGPUResource(resStr)
					info := usageByType[gpuResName]
					info.MemoryUsed += qty.Value()
					usageByType[gpuResName] = info
				}
			}

			// Second, check for GPU count resources (for exclusive mode)
			// If GPU count is set but no memory, calculate memory from GPU count * avg memory per card
			for resourceName, qty := range requests {
				resStr := string(resourceName)

				// Check if this is a GPU count resource
				if isGPUCountResource(resStr) {
					gpuCount := qty.Value()
					if gpuCount > 0 {
						// Check if memory was already set for this GPU type
						if _, hasMemory := usageByType[resStr]; !hasMemory {
							// Use average memory per card for this GPU type
							if avgMem, ok := avgMemoryPerType[resStr]; ok && avgMem > 0 {
								info := usageByType[resStr]
								info.MemoryUsed += gpuCount * avgMem
								usageByType[resStr] = info
							}
						}
					}
				}
			}
		}
	}

	return usageByType, nil
}

// calculateNamespaceUsageByType calculates GPU usage for a namespace, grouped by GPU type
func (s *QuotaService) calculateNamespaceUsageByType(namespace string) (map[string]GPUTypeUsageInfo, error) {
	if s.k8sClient == nil {
		return nil, fmt.Errorf("kubernetes client not available")
	}

	pods, err := s.k8sClient.CoreV1().Pods(namespace).List(context.Background(), metav1.ListOptions{
		FieldSelector: "status.phase=Running",
	})
	if err != nil {
		return nil, fmt.Errorf("failed to list pods: %w", err)
	}

	usageByType := make(map[string]GPUTypeUsageInfo)

	for _, pod := range pods.Items {
		for _, container := range pod.Spec.Containers {
			requests := container.Resources.Requests

			// Count GPU memory resources by type
			for resourceName, qty := range requests {
				resStr := string(resourceName)

				// Check for GPU memory resources
				if isGPUMemoryResource(resStr) {
					// Try to match memory resource to GPU resource
					// e.g., nvidia.com/gpumem -> nvidia.com/gpu
					gpuResName := matchMemoryToGPUResource(resStr)
					info := usageByType[gpuResName]
					info.MemoryUsed += qty.Value()
					usageByType[gpuResName] = info
				}
			}
		}
	}

	return usageByType, nil
}

// matchMemoryToGPUResource maps memory resource name to GPU resource name
func matchMemoryToGPUResource(memoryResource string) string {
	// nvidia.com/gpumem -> nvidia.com/gpu
	// cambricon.com/mlu.smlu.vmemory -> cambricon.com/vmlu
	// hygon.com/dcumem -> hygon.com/dcunum

	lower := strings.ToLower(memoryResource)

	switch {
	case strings.Contains(lower, "nvidia") && strings.Contains(lower, "gpumem"):
		return strings.ReplaceAll(memoryResource, "gpumem", "gpu")
	case strings.Contains(lower, "nvidia") && strings.Contains(lower, "vgpu"):
		return strings.ReplaceAll(strings.ReplaceAll(memoryResource, "memory", ""), ".mem", "")
	case strings.Contains(lower, "cambricon"):
		parts := strings.Split(memoryResource, "/")
		if len(parts) == 2 {
			return parts[0] + "/vmlu"
		}
	case strings.Contains(lower, "hygon") && strings.Contains(lower, "dcumem"):
		return strings.ReplaceAll(memoryResource, "dcumem", "dcunum")
	}

	// Default: try to remove "mem" or "memory" from the resource name
	result := strings.ReplaceAll(memoryResource, "mem", "")
	result = strings.ReplaceAll(result, "memory", "")
	return result
}

// isGPUCountResource checks if a resource is a GPU count resource
func isGPUCountResource(resource string) bool {
	resLower := strings.ToLower(resource)
	// Match patterns like */gpu, */vgpu, */vmlu, */dcunum, etc.
	return (strings.Contains(resLower, "/gpu") && !strings.Contains(resLower, "mem") && !strings.Contains(resLower, "core")) ||
		strings.Contains(resLower, "/vgpu") ||
		strings.Contains(resLower, "/vmlu") ||
		strings.Contains(resLower, "/dcunum") ||
		strings.Contains(resLower, "/npu") ||
		strings.Contains(resLower, "/gcu")
}

// isGPUMemoryResource checks if a resource is a GPU memory resource
func isGPUMemoryResource(resource string) bool {
	resLower := string(corev1.ResourceName(resource))
	return contains(resLower, "gpumem") ||
		contains(resLower, "dcumem") ||
		contains(resLower, "memory") && (contains(resLower, "gpu") || contains(resLower, "mlu") || contains(resLower, "dcu"))
}

// contains checks if a string contains a substring
func contains(s, substr string) bool {
	return len(s) >= len(substr) && (s == substr || len(s) > len(substr) &&
		(findSubstring(s, substr) >= 0))
}

func findSubstring(s, substr string) int {
	for i := 0; i <= len(s)-len(substr); i++ {
		if s[i:i+len(substr)] == substr {
			return i
		}
	}
	return -1
}

// syncToK8sResourceQuota creates or updates a K8s ResourceQuota for the namespace
func (s *QuotaService) syncToK8sResourceQuota(quota *models.NamespaceGPUQuota) error {
	if s.k8sClient == nil {
		return fmt.Errorf("kubernetes client not available")
	}

	// Build ResourceQuota object
	resourceQuota := &corev1.ResourceQuota{
		ObjectMeta: metav1.ObjectMeta{
			Name:      ManagedResourceQuotaName,
			Namespace: quota.Namespace,
			Labels: map[string]string{
				"managed-by": ManagedByLabel,
			},
		},
		Spec: corev1.ResourceQuotaSpec{
			Hard: corev1.ResourceList{},
		},
	}

	// Set limits for each configured GPU type
	for resourceName, limit := range quota.Quotas {
		// Set memory limits (in MiB, without unit conversion)
		if limit.MemoryLimit > 0 {
			// Use DecimalSI to create a plain number without unit suffix (e.g., "2048" instead of "2Gi")
			memoryQuantity := resource.NewQuantity(limit.MemoryLimit, resource.DecimalSI)

			// Determine memory resource name based on GPU type
			memoryResourceName := getMemoryResourceName(resourceName)
			if memoryResourceName != "" {
				resourceQuota.Spec.Hard[corev1.ResourceName("requests."+memoryResourceName)] = *memoryQuantity
				resourceQuota.Spec.Hard[corev1.ResourceName("limits."+memoryResourceName)] = *memoryQuantity
			}
		}
	}

	// Try to create the ResourceQuota
	_, err := s.k8sClient.CoreV1().ResourceQuotas(quota.Namespace).Create(
		context.Background(),
		resourceQuota,
		metav1.CreateOptions{},
	)

	if err != nil {
		if errors.IsAlreadyExists(err) {
			// If already exists, update it
			_, err = s.k8sClient.CoreV1().ResourceQuotas(quota.Namespace).Update(
				context.Background(),
				resourceQuota,
				metav1.UpdateOptions{},
			)
			if err != nil {
				return fmt.Errorf("failed to update K8s ResourceQuota: %w", err)
			}
		} else {
			return fmt.Errorf("failed to create K8s ResourceQuota: %w", err)
		}
	}

	return nil
}

// getMemoryResourceName returns the memory resource name for a GPU resource
func getMemoryResourceName(gpuResourceName string) string {
	lower := strings.ToLower(gpuResourceName)

	switch {
	case strings.Contains(lower, "nvidia.com/gpu"):
		return strings.ReplaceAll(gpuResourceName, "gpu", "gpumem")
	case strings.Contains(lower, "nvidia.com/vgpu"):
		return strings.ReplaceAll(gpuResourceName, "vgpu", "gpumem")
	case strings.Contains(lower, "cambricon.com/vmlu"):
		parts := strings.Split(gpuResourceName, "/")
		if len(parts) == 2 {
			return parts[0] + "/mlu.smlu.vmemory"
		}
	case strings.Contains(lower, "hygon.com/dcunum"):
		return strings.ReplaceAll(gpuResourceName, "dcunum", "dcumem")
	case strings.Contains(lower, "huawei.com/npu"):
		return "" // Huawei NPU doesn't have separate memory resource
	case strings.Contains(lower, "iluvatar.ai/vgpu"):
		return "" // Iluvatar doesn't have separate memory resource in common use
	}

	return ""
}

// deleteK8sResourceQuota deletes the K8s ResourceQuota for the namespace
func (s *QuotaService) deleteK8sResourceQuota(namespace string) error {
	if s.k8sClient == nil {
		return fmt.Errorf("kubernetes client not available")
	}

	err := s.k8sClient.CoreV1().ResourceQuotas(namespace).Delete(
		context.Background(),
		ManagedResourceQuotaName,
		metav1.DeleteOptions{},
	)

	if err != nil && !errors.IsNotFound(err) {
		return fmt.Errorf("failed to delete K8s ResourceQuota: %w", err)
	}

	return nil
}
