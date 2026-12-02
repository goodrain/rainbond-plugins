package service

import (
	"context"
	"fmt"
	"io"
	"time"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/pkg/k8s"
)

// WorkflowExecutionService 流水线执行业务逻辑层
// 负责处理流水线的执行、取消、查询等操作
// 核心功能：从模板读取配置，直接创建 Kubernetes Workflow CR 资源
type WorkflowExecutionService struct {
	executionRepo *repository.WorkflowExecutionRepository // 执行记录数据访问
	templateRepo  *repository.WorkflowTemplateRepository  // 模板数据访问
	k8sClient     *k8s.Client                             // Kubernetes 客户端
}

// NewWorkflowExecutionService 创建执行服务实例
func NewWorkflowExecutionService(
	executionRepo *repository.WorkflowExecutionRepository,
	templateRepo *repository.WorkflowTemplateRepository,
	k8sClient *k8s.Client,
) *WorkflowExecutionService {
	return &WorkflowExecutionService{
		executionRepo: executionRepo,
		templateRepo:  templateRepo,
		k8sClient:     k8sClient,
	}
}

// ExecuteResponse 执行响应结构
type ExecuteResponse struct {
	ExecutionID    string `json:"executionId"`    // 执行 ID（与 CR 名称相同）
	WorkflowCRName string `json:"workflowCrName"` // Workflow CR 名称
	Status         string `json:"status"`         // 执行状态
}

// ExecuteOptions 执行选项
type ExecuteOptions struct {
	TriggerType string // 触发类型：manual, schedule, template_version, webhook
	TriggeredBy string // 触发者：用户名、系统组件等
}

// A newly created Workflow has no status until the Operator first reconciles
// it. Use the execution record's acknowledged state only for that empty phase;
// preserve every nonempty observed phase, including future/unknown values.
func observedExecutionPhase(observed, stored string) string {
	if observed != "" {
		return observed
	}
	return stored
}

// ExecutionListItem 执行历史列表项（包含关键状态）
type ExecutionListItem struct {
	ID             uint       `json:"id"`
	WorkflowCRName string     `json:"workflowCrName"`
	TemplateID     uint       `json:"templateId"`
	WorkflowName   string     `json:"workflowName"` // 模板名称
	TriggerType    string     `json:"triggerType"`
	TriggeredBy    string     `json:"triggeredBy"`
	Phase          string     `json:"phase"` // 执行状态
	CurrentStage   *int       `json:"currentStage,omitempty"`
	TotalStages    int        `json:"totalStages"` // 总阶段数
	StartedAt      *time.Time `json:"startedAt,omitempty"`
	CompletedAt    *time.Time `json:"completedAt,omitempty"`
	Duration       *int64     `json:"duration,omitempty"` // 执行时长（秒）
	CreatedAt      time.Time  `json:"createdAt"`
}

// TaskWithStatus 任务配置+状态（合并）
type TaskWithStatus struct {
	// 任务配置（来自模板）
	Type   string                 `json:"type"`
	Name   string                 `json:"name"`
	Config map[string]interface{} `json:"config"`

	// 执行状态（来自 K8s CR）
	Status *TaskStatus `json:"status,omitempty"`
}

// TaskStatus 任务执行状态
type TaskStatus struct {
	Phase          string     `json:"phase"`
	StartTime      *time.Time `json:"startTime,omitempty"`
	CompletionTime *time.Time `json:"completionTime,omitempty"`
	Message        string     `json:"message,omitempty"`
	RetryCount     int        `json:"retryCount"`
}

// StageWithStatus 阶段配置+状态（合并）
type StageWithStatus struct {
	// 阶段配置（来自模板）
	Name       string           `json:"name"`
	TaskLayout string           `json:"taskLayout"`
	Tasks      []TaskWithStatus `json:"tasks"`

	// 执行状态（来自 K8s CR）
	Status *StageStatus `json:"status,omitempty"`
}

// StageStatus 阶段执行状态
type StageStatus struct {
	Index          int        `json:"index"`
	Phase          string     `json:"phase"`
	StartTime      *time.Time `json:"startTime,omitempty"`
	CompletionTime *time.Time `json:"completionTime,omitempty"`
}

// TemplateSnapshotWithStatus 模板快照+执行状态（合并）
type TemplateSnapshotWithStatus struct {
	UUID        string            `json:"uuid"`
	Name        string            `json:"name"`
	Description string            `json:"description"`
	Stages      []StageWithStatus `json:"stages"`
	Triggers    []model.Trigger   `json:"triggers"`
}

// ExecutionDetail 执行详情（模板配置和执行状态合并）
type ExecutionDetail struct {
	// 基本信息
	ID             uint   `json:"id"`
	WorkflowCRName string `json:"workflowCrName"`
	TemplateID     uint   `json:"templateId"`
	TriggerType    string `json:"triggerType"`
	TriggeredBy    string `json:"triggeredBy"`

	// 合并的模板快照+执行状态
	Workflow TemplateSnapshotWithStatus `json:"workflow"`

	// 总体执行状态
	Phase        string     `json:"phase"`
	CurrentStage *int       `json:"currentStage,omitempty"`
	StartedAt    *time.Time `json:"startedAt,omitempty"`
	CompletedAt  *time.Time `json:"completedAt,omitempty"`

	// 元数据
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// ExecuteWorkflow 执行流水线（核心改造：不需要任何参数）
// 功能说明：
// 1. 从 workflow_templates 表读取模板配置
// 2. 转换为 Kubernetes Workflow CR Spec 格式
// 3. 调用 K8s API 创建 Workflow CR
// 4. 记录执行历史到 workflow_executions 表
// 5. Operator 监听 CR 并创建 Executor Job 执行流水线
func (s *WorkflowExecutionService) ExecuteWorkflow(ctx context.Context, templateUUID string) (*ExecuteResponse, error) {
	return s.ExecuteWorkflowWithOptions(ctx, templateUUID, nil)
}

// ExecuteWorkflowWithOptions 执行工作流（带选项）
func (s *WorkflowExecutionService) ExecuteWorkflowWithOptions(ctx context.Context, templateUUID string, opts *ExecuteOptions) (*ExecuteResponse, error) {
	// 查询模板
	template, err := s.templateRepo.GetByUUID(ctx, templateUUID)
	if err != nil {
		// 添加日志记录 UUID
		return nil, fmt.Errorf("template not found (UUID: %s): %w", templateUUID, err)
	}

	if err := validateExecutableTemplate(template); err != nil {
		return nil, err
	}

	// 生成 CR 名称
	crName := k8s.GenerateWorkflowCRName(template.UUID)

	// 转换 Stages 为 K8s CR 格式
	k8sStages := make([]k8s.Stage, 0, len(template.Stages))
	for _, stage := range template.Stages {
		k8sTasks := make([]k8s.Task, 0, len(stage.Tasks))
		for _, task := range stage.Tasks {
			k8sTasks = append(k8sTasks, k8s.Task{
				Type:   task.Type,
				Name:   task.Name,
				Config: task.Config,
			})
		}
		k8sStages = append(k8sStages, k8s.Stage{
			Name:       stage.Name,
			TaskLayout: stage.TaskLayout,
			Tasks:      k8sTasks,
		})
	}

	// 创建 Workflow CR Spec
	spec := k8s.WorkflowSpec{
		Name:        template.Name,
		Description: template.Description,
		Cancelled:   false,
		Parameters:  nil, // 不需要额外参数
		Stages:      k8sStages,
	}

	// 创建 Workflow CR 到 K8s
	_, err = s.k8sClient.CreateWorkflow(ctx, crName, spec)
	if err != nil {
		return nil, fmt.Errorf("failed to create workflow CR: %w", err)
	}

	// 创建模板快照（保存执行时的完整配置）
	snapshot := model.TemplateSnapshotJSON{
		UUID:        template.UUID,
		Name:        template.Name,
		Description: template.Description,
		Stages:      []model.Stage(template.Stages),
		Triggers:    []model.Trigger(template.Triggers),
	}

	// 设置默认触发信息
	triggerType := "manual"
	triggeredBy := "api"
	if opts != nil {
		if opts.TriggerType != "" {
			triggerType = opts.TriggerType
		}
		if opts.TriggeredBy != "" {
			triggeredBy = opts.TriggeredBy
		}
	}

	// 创建执行记录
	execution := &model.WorkflowExecution{
		WorkflowCRName:   crName,
		TemplateID:       template.ID,
		TemplateSnapshot: snapshot,
		TriggerType:      triggerType,
		TriggeredBy:      triggeredBy,
		Phase:            "Pending",
	}

	if err := s.executionRepo.Create(ctx, execution); err != nil {
		return nil, fmt.Errorf("failed to create execution: %w", err)
	}

	return &ExecuteResponse{
		ExecutionID:    crName,
		WorkflowCRName: crName,
		Status:         "Pending",
	}, nil
}

// GetExecution 获取执行详情（模板配置和执行状态合并）
func (s *WorkflowExecutionService) GetExecution(ctx context.Context, crName string) (*ExecutionDetail, error) {
	// 1. 从数据库获取基本信息
	execution, err := s.executionRepo.GetByCRName(ctx, crName)
	if err != nil {
		return nil, fmt.Errorf("execution not found: %w", err)
	}

	// 2. 从 K8s 获取 Workflow CR Status
	status, err := s.k8sClient.GetWorkflowStatus(ctx, crName)
	if err != nil {
		// 如果 CR 已被删除或无法访问，仍返回模板快照（无状态）
		return &ExecutionDetail{
			ID:             execution.ID,
			WorkflowCRName: execution.WorkflowCRName,
			TemplateID:     execution.TemplateID,
			TriggerType:    execution.TriggerType,
			TriggeredBy:    execution.TriggeredBy,
			Workflow: TemplateSnapshotWithStatus{
				UUID:        execution.TemplateSnapshot.UUID,
				Name:        execution.TemplateSnapshot.Name,
				Description: execution.TemplateSnapshot.Description,
				Stages:      convertToStagesWithoutStatus(execution.TemplateSnapshot.Stages),
				Triggers:    execution.TemplateSnapshot.Triggers,
			},
			Phase:        execution.Phase,
			CurrentStage: execution.CurrentStage,
			StartedAt:    execution.StartedAt,
			CompletedAt:  execution.CompletedAt,
			CreatedAt:    execution.CreatedAt,
			UpdatedAt:    execution.UpdatedAt,
		}, nil
	}

	// 3. 合并模板配置和执行状态
	detail := &ExecutionDetail{
		ID:             execution.ID,
		WorkflowCRName: execution.WorkflowCRName,
		TemplateID:     execution.TemplateID,
		TriggerType:    execution.TriggerType,
		TriggeredBy:    execution.TriggeredBy,
		Phase:          observedExecutionPhase(status.Phase, execution.Phase),
		CurrentStage:   &status.CurrentStage,
		CreatedAt:      execution.CreatedAt,
		UpdatedAt:      execution.UpdatedAt,
	}

	// 转换时间
	if status.StartTime != nil {
		detail.StartedAt = &status.StartTime.Time
	}
	if status.CompletionTime != nil {
		detail.CompletedAt = &status.CompletionTime.Time
	}

	// 4. 合并 stages：模板配置 + 执行状态
	stagesWithStatus := make([]StageWithStatus, 0, len(execution.TemplateSnapshot.Stages))
	for i, stageConfig := range execution.TemplateSnapshot.Stages {
		stage := StageWithStatus{
			Name:       stageConfig.Name,
			TaskLayout: stageConfig.TaskLayout,
			Tasks:      make([]TaskWithStatus, 0, len(stageConfig.Tasks)),
		}

		// 查找对应的执行状态
		var stageStatus *k8s.StageStatus
		for j := range status.StageStatuses {
			if status.StageStatuses[j].Index == i {
				stageStatus = &status.StageStatuses[j]
				break
			}
		}

		// 设置阶段状态
		if stageStatus != nil {
			stage.Status = &StageStatus{
				Index: stageStatus.Index,
				Phase: stageStatus.Phase,
			}
			if stageStatus.StartTime != nil {
				stage.Status.StartTime = &stageStatus.StartTime.Time
			}
			if stageStatus.CompletionTime != nil {
				stage.Status.CompletionTime = &stageStatus.CompletionTime.Time
			}
		}

		// 合并 tasks：配置 + 状态
		for _, taskConfig := range stageConfig.Tasks {
			task := TaskWithStatus{
				Type:   taskConfig.Type,
				Name:   taskConfig.Name,
				Config: taskConfig.Config,
			}

			// 查找对应的任务执行状态
			if stageStatus != nil {
				for _, taskStatus := range stageStatus.TaskStatuses {
					if taskStatus.Name == taskConfig.Name {
						task.Status = &TaskStatus{
							Phase:      taskStatus.Phase,
							Message:    taskStatus.Message,
							RetryCount: taskStatus.RetryCount,
						}
						if taskStatus.StartTime != nil {
							task.Status.StartTime = &taskStatus.StartTime.Time
						}
						if taskStatus.CompletionTime != nil {
							task.Status.CompletionTime = &taskStatus.CompletionTime.Time
						}
						break
					}
				}
			}

			stage.Tasks = append(stage.Tasks, task)
		}

		stagesWithStatus = append(stagesWithStatus, stage)
	}

	// 构建合并后的 workflow 对象
	detail.Workflow = TemplateSnapshotWithStatus{
		UUID:        execution.TemplateSnapshot.UUID,
		Name:        execution.TemplateSnapshot.Name,
		Description: execution.TemplateSnapshot.Description,
		Stages:      stagesWithStatus,
		Triggers:    execution.TemplateSnapshot.Triggers,
	}

	return detail, nil
}

// convertToStagesWithoutStatus 将模板 stages 转换为无状态的 StageWithStatus
func convertToStagesWithoutStatus(stages []model.Stage) []StageWithStatus {
	result := make([]StageWithStatus, 0, len(stages))
	for _, stage := range stages {
		tasks := make([]TaskWithStatus, 0, len(stage.Tasks))
		for _, task := range stage.Tasks {
			tasks = append(tasks, TaskWithStatus{
				Type:   task.Type,
				Name:   task.Name,
				Config: task.Config,
				Status: nil, // 无状态
			})
		}
		result = append(result, StageWithStatus{
			Name:       stage.Name,
			TaskLayout: stage.TaskLayout,
			Tasks:      tasks,
			Status:     nil, // 无状态
		})
	}
	return result
}

// ListExecutions 查询执行列表（包含实时状态）
func (s *WorkflowExecutionService) ListExecutions(ctx context.Context, templateUUID string, page, pageSize int) ([]ExecutionListItem, int64, error) {
	// 查询模板
	template, err := s.templateRepo.GetByUUID(ctx, templateUUID)
	if err != nil {
		return nil, 0, fmt.Errorf("template not found: %w", err)
	}

	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}

	// 从数据库获取执行记录
	executions, total, err := s.executionRepo.ListByTemplateID(ctx, template.ID, page, pageSize)
	if err != nil {
		return nil, 0, err
	}

	// 转换为列表项，包含实时状态
	items := make([]ExecutionListItem, 0, len(executions))
	for _, execution := range executions {
		item := ExecutionListItem{
			ID:             execution.ID,
			WorkflowCRName: execution.WorkflowCRName,
			TemplateID:     execution.TemplateID,
			WorkflowName:   execution.TemplateSnapshot.Name,
			TriggerType:    execution.TriggerType,
			TriggeredBy:    execution.TriggeredBy,
			TotalStages:    len(execution.TemplateSnapshot.Stages),
			CreatedAt:      execution.CreatedAt,
		}

		// 从 K8s 获取实时状态
		status, err := s.k8sClient.GetWorkflowStatus(ctx, execution.WorkflowCRName)
		if err != nil {
			// 如果 CR 已被删除，使用数据库中的状态
			item.Phase = execution.Phase
			item.CurrentStage = execution.CurrentStage
			item.StartedAt = execution.StartedAt
			item.CompletedAt = execution.CompletedAt
		} else {
			// 使用 K8s 中的实时状态
			item.Phase = observedExecutionPhase(status.Phase, execution.Phase)
			item.CurrentStage = &status.CurrentStage
			if status.StartTime != nil {
				item.StartedAt = &status.StartTime.Time
			}
			if status.CompletionTime != nil {
				item.CompletedAt = &status.CompletionTime.Time
			}
		}

		// 计算执行时长
		if item.StartedAt != nil && item.CompletedAt != nil {
			duration := int64(item.CompletedAt.Sub(*item.StartedAt).Seconds())
			item.Duration = &duration
		}

		items = append(items, item)
	}

	return items, total, nil
}

// CancelExecution 取消执行（更新K8s CR的cancelled字段）
func (s *WorkflowExecutionService) CancelExecution(ctx context.Context, crName string) error {
	// 更新 Workflow CR cancelled 字段
	if err := s.k8sClient.UpdateWorkflowCancelled(ctx, crName); err != nil {
		return fmt.Errorf("failed to update workflow CR: %w", err)
	}

	// 更新本地执行记录
	execution, err := s.executionRepo.GetByCRName(ctx, crName)
	if err != nil {
		return fmt.Errorf("execution not found: %w", err)
	}

	execution.Phase = "Cancelled"
	now := time.Now()
	execution.CompletedAt = &now

	return s.executionRepo.Update(ctx, execution)
}

// GetExecutionLogs 获取执行日志
// follow=true: 返回 io.ReadCloser 用于流式输出
// follow=false: 返回完整日志字符串
// 所有日志都从 Pod 读取（Pod 不会删除）
func (s *WorkflowExecutionService) GetExecutionLogs(ctx context.Context, crName string, follow bool) (interface{}, error) {
	// 获取 Executor Pod 名称
	podName, err := s.k8sClient.GetExecutorPodName(ctx, crName)
	if err != nil {
		return nil, fmt.Errorf("failed to get executor pod: %w", err)
	}

	if follow {
		// 实时流式日志
		stream, err := s.k8sClient.GetPodLogs(ctx, podName, true)
		if err != nil {
			return nil, fmt.Errorf("failed to get log stream: %w", err)
		}
		return stream, nil
	}

	// 历史日志（完整）
	logs, err := s.k8sClient.GetPodLogsAsString(ctx, podName)
	if err != nil {
		return nil, fmt.Errorf("failed to get logs: %w", err)
	}
	return logs, nil
}

// StreamExecutionLogs 流式输出日志到 writer（SSE格式）
func (s *WorkflowExecutionService) StreamExecutionLogs(ctx context.Context, crName string, writer io.Writer, flusher func()) error {
	// 获取 Executor Pod 名称
	podName, err := s.k8sClient.GetExecutorPodName(ctx, crName)
	if err != nil {
		return fmt.Errorf("failed to get executor pod: %w", err)
	}

	// 流式输出日志
	return s.k8sClient.StreamPodLogs(ctx, podName, writer, flusher)
}
