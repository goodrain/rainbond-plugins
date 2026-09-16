package k8s

import (
	"context"
	"encoding/json"
	"fmt"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/client-go/dynamic"
	"k8s.io/client-go/rest"
	"k8s.io/client-go/tools/clientcmd"

	"github.com/goodrain/rbd-pipeline/executor/internal/types"
)

// Client wraps Kubernetes client for Workflow CR operations
type Client struct {
	dynamicClient dynamic.Interface
	namespace     string
}

var workflowGVR = schema.GroupVersionResource{
	Group:    "workflow.rainbond.io",
	Version:  "v1alpha1",
	Resource: "workflows",
}

// NewClient creates a new Kubernetes client
func NewClient(namespace string) (*Client, error) {
	config, err := rest.InClusterConfig()
	if err != nil {
		// Fallback to kubeconfig for local development
		config, err = clientcmd.BuildConfigFromFlags("", clientcmd.RecommendedHomeFile)
		if err != nil {
			return nil, fmt.Errorf("failed to build config: %w", err)
		}
	}

	dynamicClient, err := dynamic.NewForConfig(config)
	if err != nil {
		return nil, fmt.Errorf("failed to create dynamic client: %w", err)
	}

	return &Client{
		dynamicClient: dynamicClient,
		namespace:     namespace,
	}, nil
}

// GetWorkflow retrieves a Workflow CR
func (c *Client) GetWorkflow(ctx context.Context, name string) (*types.Workflow, error) {
	unstructuredObj, err := c.dynamicClient.Resource(workflowGVR).
		Namespace(c.namespace).
		Get(ctx, name, metav1.GetOptions{})
	if err != nil {
		return nil, fmt.Errorf("failed to get workflow: %w", err)
	}

	workflow := &types.Workflow{}
	if err := convertUnstructured(unstructuredObj, workflow); err != nil {
		return nil, err
	}

	return workflow, nil
}

// UpdateWorkflowStatus updates the status of a Workflow CR
func (c *Client) UpdateWorkflowStatus(ctx context.Context, workflow *types.Workflow) error {
	// Get the latest version first
	unstructuredObj, err := c.dynamicClient.Resource(workflowGVR).
		Namespace(c.namespace).
		Get(ctx, workflow.Name, metav1.GetOptions{})
	if err != nil {
		return fmt.Errorf("failed to get workflow for update: %w", err)
	}

	// Update status
	statusMap, err := convertToMap(workflow.Status)
	if err != nil {
		return err
	}

	if err := unstructured.SetNestedMap(unstructuredObj.Object, statusMap, "status"); err != nil {
		return fmt.Errorf("failed to set status: %w", err)
	}

	// Update the status subresource
	_, err = c.dynamicClient.Resource(workflowGVR).
		Namespace(c.namespace).
		UpdateStatus(ctx, unstructuredObj, metav1.UpdateOptions{})
	if err != nil {
		return fmt.Errorf("failed to update workflow status: %w", err)
	}

	return nil
}

// Helper function to convert unstructured object to typed object
func convertUnstructured(unstructuredObj *unstructured.Unstructured, target interface{}) error {
	data, err := unstructuredObj.MarshalJSON()
	if err != nil {
		return fmt.Errorf("failed to marshal unstructured: %w", err)
	}

	if err := json.Unmarshal(data, target); err != nil {
		return fmt.Errorf("failed to unmarshal to target: %w", err)
	}

	return nil
}

// Helper function to convert typed object to map
func convertToMap(obj interface{}) (map[string]interface{}, error) {
	data, err := json.Marshal(obj)
	if err != nil {
		return nil, fmt.Errorf("failed to marshal object: %w", err)
	}

	var result map[string]interface{}
	if err := json.Unmarshal(data, &result); err != nil {
		return nil, fmt.Errorf("failed to unmarshal to map: %w", err)
	}

	return result, nil
}
