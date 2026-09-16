package executor

import (
	"context"
	"fmt"

	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/goodrain/rbd-pipeline/executor/internal/k8s"
	"github.com/goodrain/rbd-pipeline/executor/internal/types"
)

// WorkflowExecutor executes a workflow
type WorkflowExecutor struct {
	k8sClient    *k8s.Client
	workflowName string
	namespace    string
	logger       *logrus.Logger
}

// NewWorkflowExecutor creates a new workflow executor
func NewWorkflowExecutor(workflowName, namespace string) (*WorkflowExecutor, error) {
	logger := logrus.New()
	logger.SetFormatter(&logrus.TextFormatter{
		FullTimestamp: true,
	})

	k8sClient, err := k8s.NewClient(namespace)
	if err != nil {
		return nil, fmt.Errorf("failed to create k8s client: %w", err)
	}

	return &WorkflowExecutor{
		k8sClient:    k8sClient,
		workflowName: workflowName,
		namespace:    namespace,
		logger:       logger,
	}, nil
}

// Execute executes the workflow
func (e *WorkflowExecutor) Execute(ctx context.Context) error {
	e.logger.Infof("Starting workflow execution: %s", e.workflowName)

	// Get workflow CR
	workflow, err := e.k8sClient.GetWorkflow(ctx, e.workflowName)
	if err != nil {
		return fmt.Errorf("failed to get workflow: %w", err)
	}

	e.logger.Infof("Workflow name: %s", workflow.Spec.Name)
	e.logger.Infof("Number of stages: %d", len(workflow.Spec.Stages))

	// Initialize status if not already done
	if workflow.Status.StageStatuses == nil {
		workflow.Status.StageStatuses = make([]types.StageStatus, len(workflow.Spec.Stages))
		for i, stage := range workflow.Spec.Stages {
			workflow.Status.StageStatuses[i] = types.StageStatus{
				Name:         stage.Name,
				Index:        i,
				Phase:        types.PhasePending,
				TaskStatuses: make([]types.TaskStatus, len(stage.Tasks)),
			}
			for j, task := range stage.Tasks {
				workflow.Status.StageStatuses[i].TaskStatuses[j] = types.TaskStatus{
					Name:  task.Name,
					Type:  task.Type,
					Phase: types.PhasePending,
				}
			}
		}

		if err := e.k8sClient.UpdateWorkflowStatus(ctx, workflow); err != nil {
			return fmt.Errorf("failed to initialize workflow status: %w", err)
		}
	}

	// Execute stages sequentially
	for i, stage := range workflow.Spec.Stages {
		// Check for cancellation before starting each stage
		workflow, err = e.k8sClient.GetWorkflow(ctx, e.workflowName)
		if err != nil {
			return fmt.Errorf("failed to get workflow: %w", err)
		}

		if workflow.Spec.Cancelled {
			e.logger.Warnf("Workflow execution cancelled by user")
			workflow.Status.Phase = types.PhaseCancelled
			now := metav1.Now()
			workflow.Status.CompletionTime = &now
			e.k8sClient.UpdateWorkflowStatus(ctx, workflow)
			return fmt.Errorf("workflow execution cancelled")
		}

		e.logger.Infof("=== Stage %d: %s ===", i, stage.Name)

		// Update current stage
		workflow.Status.CurrentStage = i
		workflow.Status.StageStatuses[i].Phase = types.PhaseRunning
		now := metav1.Now()
		workflow.Status.StageStatuses[i].StartTime = &now

		if err := e.k8sClient.UpdateWorkflowStatus(ctx, workflow); err != nil {
			return fmt.Errorf("failed to update stage status: %w", err)
		}

		// Execute stage
		stageExecutor := NewStageExecutor(e.k8sClient, workflow, i, e.logger)
		if err := stageExecutor.Execute(ctx); err != nil {
			e.logger.Errorf("Stage %d failed: %v", i, err)
			workflow.Status.StageStatuses[i].Phase = types.PhaseFailed
			now := metav1.Now()
			workflow.Status.StageStatuses[i].CompletionTime = &now

			// Update workflow overall status to Failed
			workflow.Status.Phase = types.PhaseFailed
			workflow.Status.CompletionTime = &now

			e.k8sClient.UpdateWorkflowStatus(ctx, workflow)
			return fmt.Errorf("stage %d failed: %w", i, err)
		}

		// Mark stage as succeeded
		e.logger.Infof("Stage %d completed successfully", i)
		workflow.Status.StageStatuses[i].Phase = types.PhaseSucceeded
		now = metav1.Now()
		workflow.Status.StageStatuses[i].CompletionTime = &now

		if err := e.k8sClient.UpdateWorkflowStatus(ctx, workflow); err != nil {
			return fmt.Errorf("failed to update stage completion: %w", err)
		}
	}

	// All stages completed successfully - update workflow overall status
	e.logger.Infof("All stages completed successfully")
	workflow.Status.Phase = types.PhaseSucceeded
	now := metav1.Now()
	workflow.Status.CompletionTime = &now

	if err := e.k8sClient.UpdateWorkflowStatus(ctx, workflow); err != nil {
		return fmt.Errorf("failed to update workflow completion: %w", err)
	}

	e.logger.Infof("Workflow execution completed successfully: %s", workflow.Spec.Name)
	return nil
}
