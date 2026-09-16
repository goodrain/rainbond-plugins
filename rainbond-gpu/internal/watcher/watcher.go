package watcher

import (
	"context"
	"fmt"
	"log"

	appsv1 "k8s.io/api/apps/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/watch"
	"k8s.io/client-go/kubernetes"
)

// ResourceWatcher watches Kubernetes resources and triggers event handlers
type ResourceWatcher struct {
	clientset       *kubernetes.Clientset
	ctx             context.Context
	cancel          context.CancelFunc
	handlers        *EventHandlers
	gpuConfigurator *GPUConfigurator
}

// EventHandlers contains handlers for different resource events
type EventHandlers struct {
	OnDeploymentCreated   func(*appsv1.Deployment)
	OnDeploymentUpdated   func(*appsv1.Deployment)
	OnDeploymentDeleted   func(*appsv1.Deployment)
	OnStatefulSetCreated  func(*appsv1.StatefulSet)
	OnStatefulSetUpdated  func(*appsv1.StatefulSet)
	OnStatefulSetDeleted  func(*appsv1.StatefulSet)
}

// NewResourceWatcher creates a new ResourceWatcher
func NewResourceWatcher(clientset *kubernetes.Clientset, handlers *EventHandlers, gpuConfigurator *GPUConfigurator) *ResourceWatcher {
	ctx, cancel := context.WithCancel(context.Background())

	if handlers == nil {
		handlers = &EventHandlers{}
	}

	return &ResourceWatcher{
		clientset:       clientset,
		ctx:             ctx,
		cancel:          cancel,
		handlers:        handlers,
		gpuConfigurator: gpuConfigurator,
	}
}

// Start begins watching resources
func (w *ResourceWatcher) Start() error {
	log.Println("Starting ResourceWatcher...")

	// Start watching Deployments
	go w.watchDeployments()

	// Start watching StatefulSets
	go w.watchStatefulSets()

	log.Println("ResourceWatcher started successfully")
	return nil
}

// Stop stops watching resources
func (w *ResourceWatcher) Stop() {
	log.Println("Stopping ResourceWatcher...")
	w.cancel()
}

// watchDeployments watches for Deployment events across all namespaces
func (w *ResourceWatcher) watchDeployments() {
	for {
		select {
		case <-w.ctx.Done():
			log.Println("Deployment watcher stopped")
			return
		default:
			w.runDeploymentWatch()
		}
	}
}

// runDeploymentWatch runs a single watch cycle for Deployments
func (w *ResourceWatcher) runDeploymentWatch() {
	watcher, err := w.clientset.AppsV1().Deployments("").Watch(w.ctx, metav1.ListOptions{})
	if err != nil {
		log.Printf("Error creating Deployment watcher: %v", err)
		return
	}
	defer watcher.Stop()

	log.Println("Watching Deployments...")

	for event := range watcher.ResultChan() {
		deployment, ok := event.Object.(*appsv1.Deployment)
		if !ok {
			log.Printf("Unexpected object type in Deployment watch: %T", event.Object)
			continue
		}

		switch event.Type {
		case watch.Added:
			// Auto-configure GPU if service_id label exists
			if w.gpuConfigurator != nil {
				if err := w.gpuConfigurator.ConfigureDeploymentGPU(deployment); err != nil {
					log.Printf("Failed to auto-configure GPU for Deployment %s/%s: %v",
						deployment.Namespace, deployment.Name, err)
				}
			}

			if w.handlers.OnDeploymentCreated != nil {
				w.handlers.OnDeploymentCreated(deployment)
			}

		case watch.Modified:
			// Auto-configure GPU if service_id label exists
			if w.gpuConfigurator != nil {
				if err := w.gpuConfigurator.ConfigureDeploymentGPU(deployment); err != nil {
					log.Printf("Failed to auto-configure GPU for Deployment %s/%s: %v",
						deployment.Namespace, deployment.Name, err)
				}
			}

			if w.handlers.OnDeploymentUpdated != nil {
				w.handlers.OnDeploymentUpdated(deployment)
			}

		case watch.Deleted:
			if w.handlers.OnDeploymentDeleted != nil {
				w.handlers.OnDeploymentDeleted(deployment)
			}

		case watch.Error:
			log.Printf("Watch error for Deployment: %v", event.Object)
		}
	}

	log.Println("Deployment watch channel closed, restarting...")
}

// watchStatefulSets watches for StatefulSet events across all namespaces
func (w *ResourceWatcher) watchStatefulSets() {
	for {
		select {
		case <-w.ctx.Done():
			log.Println("StatefulSet watcher stopped")
			return
		default:
			w.runStatefulSetWatch()
		}
	}
}

// runStatefulSetWatch runs a single watch cycle for StatefulSets
func (w *ResourceWatcher) runStatefulSetWatch() {
	watcher, err := w.clientset.AppsV1().StatefulSets("").Watch(w.ctx, metav1.ListOptions{})
	if err != nil {
		log.Printf("Error creating StatefulSet watcher: %v", err)
		return
	}
	defer watcher.Stop()

	log.Println("Watching StatefulSets...")

	for event := range watcher.ResultChan() {
		sts, ok := event.Object.(*appsv1.StatefulSet)
		if !ok {
			log.Printf("Unexpected object type in StatefulSet watch: %T", event.Object)
			continue
		}

		switch event.Type {
		case watch.Added:
			// Auto-configure GPU if service_id label exists
			if w.gpuConfigurator != nil {
				if err := w.gpuConfigurator.ConfigureStatefulSetGPU(sts); err != nil {
					log.Printf("Failed to auto-configure GPU for StatefulSet %s/%s: %v",
						sts.Namespace, sts.Name, err)
				}
			}

			if w.handlers.OnStatefulSetCreated != nil {
				w.handlers.OnStatefulSetCreated(sts)
			}

		case watch.Modified:
			// Auto-configure GPU if service_id label exists
			if w.gpuConfigurator != nil {
				if err := w.gpuConfigurator.ConfigureStatefulSetGPU(sts); err != nil {
					log.Printf("Failed to auto-configure GPU for StatefulSet %s/%s: %v",
						sts.Namespace, sts.Name, err)
				}
			}

			if w.handlers.OnStatefulSetUpdated != nil {
				w.handlers.OnStatefulSetUpdated(sts)
			}

		case watch.Deleted:
			if w.handlers.OnStatefulSetDeleted != nil {
				w.handlers.OnStatefulSetDeleted(sts)
			}

		case watch.Error:
			log.Printf("Watch error for StatefulSet: %v", event.Object)
		}
	}

	log.Println("StatefulSet watch channel closed, restarting...")
}

// PrintResourceInfo prints detailed information about a Deployment or StatefulSet
func PrintDeploymentInfo(deploy *appsv1.Deployment) {
	fmt.Printf("┌─────────────────────────────────────────────────────────────\n")
	fmt.Printf("│ Deployment: %s/%s\n", deploy.Namespace, deploy.Name)
	fmt.Printf("│ Replicas: %d desired, %d ready\n",
		*deploy.Spec.Replicas, deploy.Status.ReadyReplicas)

	// Check for GPU requests
	for _, container := range deploy.Spec.Template.Spec.Containers {
		if container.Resources.Requests != nil {
			for resourceName, qty := range container.Resources.Requests {
				resStr := string(resourceName)
				if isGPUResource(resStr) {
					fmt.Printf("│ Container %s: %s = %v\n",
						container.Name, resourceName, qty.String())
				}
			}
		}
	}
	fmt.Printf("└─────────────────────────────────────────────────────────────\n")
}

func PrintStatefulSetInfo(sts *appsv1.StatefulSet) {
	fmt.Printf("┌─────────────────────────────────────────────────────────────\n")
	fmt.Printf("│ StatefulSet: %s/%s\n", sts.Namespace, sts.Name)
	fmt.Printf("│ Replicas: %d desired, %d ready\n",
		*sts.Spec.Replicas, sts.Status.ReadyReplicas)

	// Check for GPU requests
	for _, container := range sts.Spec.Template.Spec.Containers {
		if container.Resources.Requests != nil {
			for resourceName, qty := range container.Resources.Requests {
				resStr := string(resourceName)
				if isGPUResource(resStr) {
					fmt.Printf("│ Container %s: %s = %v\n",
						container.Name, resourceName, qty.String())
				}
			}
		}
	}
	fmt.Printf("└─────────────────────────────────────────────────────────────\n")
}

// isGPUResource checks if a resource name is GPU-related
func isGPUResource(resourceName string) bool {
	keywords := []string{"gpu", "vgpu", "mlu", "vmlu", "dcu", "npu", "gcu"}
	resourceLower := resourceName
	for _, keyword := range keywords {
		if contains(resourceLower, keyword) {
			return true
		}
	}
	return false
}

func contains(s, substr string) bool {
	return len(s) >= len(substr) && findSubstring(s, substr) >= 0
}

func findSubstring(s, substr string) int {
	for i := 0; i <= len(s)-len(substr); i++ {
		if s[i:i+len(substr)] == substr {
			return i
		}
	}
	return -1
}
