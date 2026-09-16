package watcher

import (
	"context"
	"fmt"
	"log"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/client-go/kubernetes"

	"github.com/rainbond/rainbond-gpu/internal/models"
	"github.com/rainbond/rainbond-gpu/internal/service"
)

const (
	// Label key for service ID
	ServiceIDLabel = "service_alias"
	// Maximum retry attempts for update conflicts
	maxRetries = 3
	// Retry delay
	retryDelay = 100 * time.Millisecond
)

// GPUConfigurator handles automatic GPU configuration for workloads
type GPUConfigurator struct {
	clientset           *kubernetes.Clientset
	componentGPUService *service.ComponentGPUService
}

// NewGPUConfigurator creates a new GPU configurator
func NewGPUConfigurator(clientset *kubernetes.Clientset, componentGPUService *service.ComponentGPUService) *GPUConfigurator {
	return &GPUConfigurator{
		clientset:           clientset,
		componentGPUService: componentGPUService,
	}
}

// ConfigureDeploymentGPU automatically configures GPU for a Deployment based on service_id label
func (gc *GPUConfigurator) ConfigureDeploymentGPU(deploy *appsv1.Deployment) error {
	// Check if deployment has service_id label
	serviceID, exists := deploy.Labels[ServiceIDLabel]
	if !exists {
		return nil
	}

	// Get GPU configuration for this service
	config, err := gc.componentGPUService.GetConfig(serviceID)
	if err != nil {
		return nil // Not an error, just no config
	}

	// Retry logic for handling concurrent updates
	var lastErr error
	for attempt := 0; attempt < maxRetries; attempt++ {
		if attempt > 0 {
			// Wait before retrying
			time.Sleep(retryDelay * time.Duration(attempt))

			// Fetch the latest version of the deployment
			deploy, err = gc.clientset.AppsV1().Deployments(deploy.Namespace).Get(
				context.Background(),
				deploy.Name,
				metav1.GetOptions{},
			)
			if err != nil {
				return fmt.Errorf("failed to get latest deployment: %w", err)
			}
		}

		// Apply GPU configuration to deployment
		updated := gc.applyGPUToDeployment(deploy, config)
		if !updated {
			return nil
		}

		// Update the deployment
		_, err = gc.clientset.AppsV1().Deployments(deploy.Namespace).Update(
			context.Background(),
			deploy,
			metav1.UpdateOptions{},
		)
		if err == nil {
			log.Printf("✅ GPU configured for Deployment %s/%s: %s x%d (%d MiB)",
				deploy.Namespace, deploy.Name, config.GPUType, config.GPUCount, config.GPUMemory)
			return nil
		}

		// Check if it's a conflict error
		if errors.IsConflict(err) {
			lastErr = err
			log.Printf("⚠️  Conflict updating Deployment %s/%s (attempt %d/%d), retrying...",
				deploy.Namespace, deploy.Name, attempt+1, maxRetries)
			continue
		}

		// Other errors, return immediately
		return fmt.Errorf("failed to update deployment: %w", err)
	}

	return fmt.Errorf("failed to update deployment after %d retries: %w", maxRetries, lastErr)
}

// ConfigureStatefulSetGPU automatically configures GPU for a StatefulSet based on service_id label
func (gc *GPUConfigurator) ConfigureStatefulSetGPU(sts *appsv1.StatefulSet) error {
	// Check if statefulset has service_id label
	serviceID, exists := sts.Labels[ServiceIDLabel]
	if !exists {
		return nil
	}

	// Get GPU configuration for this service
	config, err := gc.componentGPUService.GetConfig(serviceID)
	if err != nil {
		return nil // Not an error, just no config
	}

	// Retry logic for handling concurrent updates
	var lastErr error
	for attempt := 0; attempt < maxRetries; attempt++ {
		if attempt > 0 {
			// Wait before retrying
			time.Sleep(retryDelay * time.Duration(attempt))

			// Fetch the latest version of the statefulset
			sts, err = gc.clientset.AppsV1().StatefulSets(sts.Namespace).Get(
				context.Background(),
				sts.Name,
				metav1.GetOptions{},
			)
			if err != nil {
				return fmt.Errorf("failed to get latest statefulset: %w", err)
			}
		}

		// Apply GPU configuration to statefulset
		updated := gc.applyGPUToStatefulSet(sts, config)
		if !updated {
			return nil
		}

		// Update the statefulset
		_, err = gc.clientset.AppsV1().StatefulSets(sts.Namespace).Update(
			context.Background(),
			sts,
			metav1.UpdateOptions{},
		)
		if err == nil {
			log.Printf("✅ GPU configured for StatefulSet %s/%s: %s x%d (%d MiB)",
				sts.Namespace, sts.Name, config.GPUType, config.GPUCount, config.GPUMemory)
			return nil
		}

		// Check if it's a conflict error
		if errors.IsConflict(err) {
			lastErr = err
			log.Printf("⚠️  Conflict updating StatefulSet %s/%s (attempt %d/%d), retrying...",
				sts.Namespace, sts.Name, attempt+1, maxRetries)
			continue
		}

		// Other errors, return immediately
		return fmt.Errorf("failed to update statefulset: %w", err)
	}

	return fmt.Errorf("failed to update statefulset after %d retries: %w", maxRetries, lastErr)
}

// applyGPUToDeployment applies GPU configuration to deployment spec
func (gc *GPUConfigurator) applyGPUToDeployment(deploy *appsv1.Deployment, config *models.ComponentGPUConfig) bool {
	updated := false

	for i := range deploy.Spec.Template.Spec.Containers {
		container := &deploy.Spec.Template.Spec.Containers[i]

		if container.Resources.Requests == nil {
			container.Resources.Requests = corev1.ResourceList{}
		}
		if container.Resources.Limits == nil {
			container.Resources.Limits = corev1.ResourceList{}
		}

		// Apply GPU count
		if config.GPUCount > 0 && config.GPUType != "" {
			gpuQuantity := resource.NewQuantity(int64(config.GPUCount), resource.DecimalSI)
			resourceName := corev1.ResourceName(config.GPUType)

			// Check if already set correctly
			if existingQty, exists := container.Resources.Requests[resourceName]; !exists || !existingQty.Equal(*gpuQuantity) {
				container.Resources.Requests[resourceName] = *gpuQuantity
				container.Resources.Limits[resourceName] = *gpuQuantity
				updated = true
			}
		}

		// Apply GPU memory (only if not in exclusive mode)
		if !config.ExclusiveMode && config.GPUMemory > 0 && config.GPUType != "" {
			memoryResourceName := gc.getMemoryResourceName(config.GPUType)
			if memoryResourceName != "" {
				memoryQuantity := resource.NewQuantity(int64(config.GPUMemory), resource.DecimalSI) // GPU memory in MiB
				resourceName := corev1.ResourceName(memoryResourceName)

				// Check if already set correctly
				if existingQty, exists := container.Resources.Requests[resourceName]; !exists || !existingQty.Equal(*memoryQuantity) {
					container.Resources.Requests[resourceName] = *memoryQuantity
					container.Resources.Limits[resourceName] = *memoryQuantity
					updated = true
				}
			}
		}

		// Remove GPU memory resource if in exclusive mode
		if config.ExclusiveMode && config.GPUType != "" {
			memoryResourceName := gc.getMemoryResourceName(config.GPUType)
			if memoryResourceName != "" {
				resourceName := corev1.ResourceName(memoryResourceName)
				if _, exists := container.Resources.Requests[resourceName]; exists {
					delete(container.Resources.Requests, resourceName)
					delete(container.Resources.Limits, resourceName)
					updated = true
				}
			}
		}
	}

	return updated
}

// applyGPUToStatefulSet applies GPU configuration to statefulset spec
func (gc *GPUConfigurator) applyGPUToStatefulSet(sts *appsv1.StatefulSet, config *models.ComponentGPUConfig) bool {
	updated := false

	for i := range sts.Spec.Template.Spec.Containers {
		container := &sts.Spec.Template.Spec.Containers[i]

		if container.Resources.Requests == nil {
			container.Resources.Requests = corev1.ResourceList{}
		}
		if container.Resources.Limits == nil {
			container.Resources.Limits = corev1.ResourceList{}
		}

		// Apply GPU count
		if config.GPUCount > 0 && config.GPUType != "" {
			gpuQuantity := resource.NewQuantity(int64(config.GPUCount), resource.DecimalSI)
			resourceName := corev1.ResourceName(config.GPUType)

			// Check if already set correctly
			if existingQty, exists := container.Resources.Requests[resourceName]; !exists || !existingQty.Equal(*gpuQuantity) {
				container.Resources.Requests[resourceName] = *gpuQuantity
				container.Resources.Limits[resourceName] = *gpuQuantity
				updated = true
			}
		}

		// Apply GPU memory (only if not in exclusive mode)
		if !config.ExclusiveMode && config.GPUMemory > 0 && config.GPUType != "" {
			memoryResourceName := gc.getMemoryResourceName(config.GPUType)
			if memoryResourceName != "" {
				memoryQuantity := resource.NewQuantity(int64(config.GPUMemory), resource.DecimalSI) // GPU memory in MiB
				resourceName := corev1.ResourceName(memoryResourceName)

				// Check if already set correctly
				if existingQty, exists := container.Resources.Requests[resourceName]; !exists || !existingQty.Equal(*memoryQuantity) {
					container.Resources.Requests[resourceName] = *memoryQuantity
					container.Resources.Limits[resourceName] = *memoryQuantity
					updated = true
				}
			}
		}

		// Remove GPU memory resource if in exclusive mode
		if config.ExclusiveMode && config.GPUType != "" {
			memoryResourceName := gc.getMemoryResourceName(config.GPUType)
			if memoryResourceName != "" {
				resourceName := corev1.ResourceName(memoryResourceName)
				if _, exists := container.Resources.Requests[resourceName]; exists {
					delete(container.Resources.Requests, resourceName)
					delete(container.Resources.Limits, resourceName)
					updated = true
				}
			}
		}
	}

	return updated
}

// getMemoryResourceName returns the memory resource name for a GPU resource
func (gc *GPUConfigurator) getMemoryResourceName(gpuResourceName string) string {
	switch gpuResourceName {
	case "nvidia.com/gpu":
		return "nvidia.com/gpumem"
	case "nvidia.com/vgpu":
		return "nvidia.com/gpumem"
	case "cambricon.com/vmlu":
		return "cambricon.com/mlu.smlu.vmemory"
	case "hygon.com/dcunum":
		return "hygon.com/dcumem"
	default:
		return ""
	}
}
