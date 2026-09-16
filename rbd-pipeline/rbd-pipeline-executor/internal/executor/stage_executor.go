package executor

import (
	"context"
	"fmt"
	"sync"

	"github.com/sirupsen/logrus"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	"github.com/goodrain/rbd-pipeline/executor/internal/executor/tasks"
	"github.com/goodrain/rbd-pipeline/executor/internal/k8s"
	"github.com/goodrain/rbd-pipeline/executor/internal/types"
)

// StageExecutor executes a single stage
type StageExecutor struct {
	k8sClient  *k8s.Client
	workflow   *types.Workflow
	stageIndex int
	logger     *logrus.Logger
}

// NewStageExecutor creates a new stage executor
func NewStageExecutor(k8sClient *k8s.Client, workflow *types.Workflow, stageIndex int, logger *logrus.Logger) *StageExecutor {
	return &StageExecutor{
		k8sClient:  k8sClient,
		workflow:   workflow,
		stageIndex: stageIndex,
		logger:     logger,
	}
}

// Execute executes the stage
func (e *StageExecutor) Execute(ctx context.Context) error {
	stage := e.workflow.Spec.Stages[e.stageIndex]
	stageStatus := &e.workflow.Status.StageStatuses[e.stageIndex]

	e.logger.Infof("Stage layout: %s", stage.TaskLayout)
	e.logger.Infof("Number of tasks: %d", len(stage.Tasks))

	if stage.TaskLayout == "parallel" {
		return e.executeParallel(ctx, stage, stageStatus)
	}
	return e.executeSerial(ctx, stage, stageStatus)
}

// executeSerial executes tasks serially
func (e *StageExecutor) executeSerial(ctx context.Context, stage types.Stage, stageStatus *types.StageStatus) error {
	for i, task := range stage.Tasks {
		// Check for cancellation before starting each task
		workflow, err := e.k8sClient.GetWorkflow(ctx, e.workflow.Name)
		if err != nil {
			return fmt.Errorf("failed to get workflow: %w", err)
		}

		if workflow.Spec.Cancelled {
			e.logger.Warnf("Workflow execution cancelled by user during task execution")
			return fmt.Errorf("workflow execution cancelled")
		}

		e.logger.Infof("  Task %d/%d: %s (type: %s)", i+1, len(stage.Tasks), task.Name, task.Type)

		// Update task status to Running
		stageStatus.TaskStatuses[i].Phase = types.PhaseRunning
		now := metav1.Now()
		stageStatus.TaskStatuses[i].StartTime = &now
		if err := e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow); err != nil {
			return err
		}

		// Execute task
		if err := e.executeTask(ctx, task, &stageStatus.TaskStatuses[i]); err != nil {
			e.logger.Errorf("  Task %d failed: %v", i+1, err)
			stageStatus.TaskStatuses[i].Phase = types.PhaseFailed
			now := metav1.Now()
			stageStatus.TaskStatuses[i].CompletionTime = &now
			stageStatus.TaskStatuses[i].Message = err.Error()
			e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow)
			return fmt.Errorf("task %d failed: %w", i, err)
		}

		// Mark task as succeeded
		e.logger.Infof("  Task %d completed", i+1)
		stageStatus.TaskStatuses[i].Phase = types.PhaseSucceeded
		now = metav1.Now()
		stageStatus.TaskStatuses[i].CompletionTime = &now
		if err := e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow); err != nil {
			return err
		}
	}

	return nil
}

// executeParallel executes tasks in parallel
func (e *StageExecutor) executeParallel(ctx context.Context, stage types.Stage, stageStatus *types.StageStatus) error {
	var wg sync.WaitGroup
	errChan := make(chan error, len(stage.Tasks))

	for i, task := range stage.Tasks {
		wg.Add(1)

		go func(taskIndex int, t types.Task) {
			defer wg.Done()

			// Check for cancellation before starting each task
			workflow, err := e.k8sClient.GetWorkflow(ctx, e.workflow.Name)
			if err != nil {
				e.logger.Errorf("Failed to get workflow: %v", err)
				errChan <- fmt.Errorf("failed to get workflow: %w", err)
				return
			}

			if workflow.Spec.Cancelled {
				e.logger.Warnf("Workflow execution cancelled by user during parallel task execution")
				errChan <- fmt.Errorf("workflow execution cancelled")
				return
			}

			e.logger.Infof("  Task %d/%d (parallel): %s (type: %s)", taskIndex+1, len(stage.Tasks), t.Name, t.Type)

			// Update task status to Running
			stageStatus.TaskStatuses[taskIndex].Phase = types.PhaseRunning
			now := metav1.Now()
			stageStatus.TaskStatuses[taskIndex].StartTime = &now
			e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow)

			// Execute task
			if err := e.executeTask(ctx, t, &stageStatus.TaskStatuses[taskIndex]); err != nil {
				e.logger.Errorf("  Task %d failed: %v", taskIndex+1, err)
				stageStatus.TaskStatuses[taskIndex].Phase = types.PhaseFailed
				now := metav1.Now()
				stageStatus.TaskStatuses[taskIndex].CompletionTime = &now
				stageStatus.TaskStatuses[taskIndex].Message = err.Error()
				e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow)
				errChan <- err
				return
			}

			// Mark task as succeeded
			e.logger.Infof("  Task %d completed", taskIndex+1)
			stageStatus.TaskStatuses[taskIndex].Phase = types.PhaseSucceeded
			now = metav1.Now()
			stageStatus.TaskStatuses[taskIndex].CompletionTime = &now
			e.k8sClient.UpdateWorkflowStatus(ctx, e.workflow)
		}(i, task)
	}

	wg.Wait()
	close(errChan)

	// Check for errors
	if len(errChan) > 0 {
		return <-errChan
	}

	return nil
}

// executeTask executes a single task
func (e *StageExecutor) executeTask(ctx context.Context, task types.Task, taskStatus *types.TaskStatus) error {
	e.logger.Infof("    Executing task: %s (type: %s)", task.Name, task.Type)
	e.logger.Debugf("    Task config: %+v", task.Config)

	// 创建任务配置，并设置上下文信息
	stage := e.workflow.Spec.Stages[e.stageIndex]
	taskConfig := tasks.NewTaskConfig(e.logger).WithContext(
		e.workflow.Spec.Name, // 流水线名称
		stage.Name,           // 阶段名称
		task.Name,            // 任务名称
	)

	// 根据任务类型选择执行器
	var executor tasks.TaskExecutor
	switch task.Type {
	case "deploy":
		executor = tasks.NewDeployExecutor(taskConfig)
	case "notification":
		executor = tasks.NewNotificationExecutor(taskConfig)
	case "grayscale":
		executor = tasks.NewGrayscaleExecutor(taskConfig)
	case "rollback":
		executor = tasks.NewGrayRollbackExecutor(taskConfig)
	case "approval":
		executor = tasks.NewApprovalExecutor(taskConfig)
	default:
		return fmt.Errorf("unknown task type: %s", task.Type)
	}

	// 执行任务
	if err := executor.Execute(ctx, task.Config); err != nil {
		return fmt.Errorf("task execution failed: %w", err)
	}

	e.logger.Infof("    Task execution completed successfully")
	return nil
}
