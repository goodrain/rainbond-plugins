package watcher

import (
	appsv1 "k8s.io/api/apps/v1"
)

// DefaultEventHandlers returns the default event handlers
func DefaultEventHandlers() *EventHandlers {
	return &EventHandlers{
		OnDeploymentCreated:  handleDeploymentCreated,
		OnDeploymentUpdated:  handleDeploymentUpdated,
		OnDeploymentDeleted:  handleDeploymentDeleted,
		OnStatefulSetCreated: handleStatefulSetCreated,
		OnStatefulSetUpdated: handleStatefulSetUpdated,
		OnStatefulSetDeleted: handleStatefulSetDeleted,
	}
}

// handleDeploymentCreated handles Deployment creation events
func handleDeploymentCreated(deploy *appsv1.Deployment) {
	// Additional logic can be added here:
	// - Validate quota
	// - Send notifications
	// - Record metrics
}

// handleDeploymentUpdated handles Deployment update events
func handleDeploymentUpdated(deploy *appsv1.Deployment) {
	// Additional logic can be added here
}

// handleDeploymentDeleted handles Deployment deletion events
func handleDeploymentDeleted(deploy *appsv1.Deployment) {
	// Additional logic can be added here
}

// handleStatefulSetCreated handles StatefulSet creation events
func handleStatefulSetCreated(sts *appsv1.StatefulSet) {
	// Additional logic can be added here:
	// - Validate quota
	// - Send notifications
	// - Record metrics
}

// handleStatefulSetUpdated handles StatefulSet update events
func handleStatefulSetUpdated(sts *appsv1.StatefulSet) {
	// Additional logic can be added here
}

// handleStatefulSetDeleted handles StatefulSet deletion events
func handleStatefulSetDeleted(sts *appsv1.StatefulSet) {
	// Additional logic can be added here
}

// checkDeploymentGPU checks if a Deployment requests GPU resources
func checkDeploymentGPU(deploy *appsv1.Deployment) bool {
	for _, container := range deploy.Spec.Template.Spec.Containers {
		if container.Resources.Requests != nil {
			for resourceName := range container.Resources.Requests {
				if isGPUResource(string(resourceName)) {
					return true
				}
			}
		}
	}
	return false
}

// checkStatefulSetGPU checks if a StatefulSet requests GPU resources
func checkStatefulSetGPU(sts *appsv1.StatefulSet) bool {
	for _, container := range sts.Spec.Template.Spec.Containers {
		if container.Resources.Requests != nil {
			for resourceName := range container.Resources.Requests {
				if isGPUResource(string(resourceName)) {
					return true
				}
			}
		}
	}
	return false
}
