package service

import (
	"context"
	"fmt"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
)

// TriggerService 触发器业务逻辑层
// 注意：触发器的创建、更新、删除主要通过流水线模板接口完成
// 此服务主要用于查询触发器列表和内部逻辑调用
type TriggerService struct {
	triggerRepo      *repository.TriggerRepository
	templateRepo     *repository.WorkflowTemplateRepository
	executionService *WorkflowExecutionService
}

// NewTriggerService 创建触发器服务
func NewTriggerService(
	triggerRepo *repository.TriggerRepository,
	templateRepo *repository.WorkflowTemplateRepository,
	executionService *WorkflowExecutionService,
) *TriggerService {
	return &TriggerService{
		triggerRepo:      triggerRepo,
		templateRepo:     templateRepo,
		executionService: executionService,
	}
}

// UpdateTriggerRequest 更新触发器请求
type UpdateTriggerRequest struct {
	Enabled bool `json:"enabled"`
}

// ListTriggers 查询触发器列表
func (s *TriggerService) ListTriggers(ctx context.Context, templateUUID string) ([]model.Trigger, error) {
	// 查询模板
	template, err := s.templateRepo.GetByUUID(ctx, templateUUID)
	if err != nil {
		return nil, fmt.Errorf("template not found: %w", err)
	}

	return s.triggerRepo.ListByTemplateID(ctx, template.ID)
}

// GetTrigger 获取触发器详情（内部使用，不对外暴露HTTP接口）
func (s *TriggerService) GetTrigger(ctx context.Context, id uint) (*model.Trigger, error) {
	return s.triggerRepo.GetByID(ctx, id)
}

// UpdateTrigger 更新触发器（内部使用，如定时任务调度器可能需要启用/禁用触发器）
// 注意：对外的触发器管理统一通过流水线模板接口完成
func (s *TriggerService) UpdateTrigger(ctx context.Context, id uint, req *UpdateTriggerRequest) error {
	trigger, err := s.triggerRepo.GetByID(ctx, id)
	if err != nil {
		return fmt.Errorf("trigger not found: %w", err)
	}

	trigger.Enabled = req.Enabled

	return s.triggerRepo.Update(ctx, trigger)
}

// DeleteTrigger 删除触发器（内部使用，不对外暴露HTTP接口）
// 注意：对外的触发器删除通过流水线模板更新/删除接口完成
func (s *TriggerService) DeleteTrigger(ctx context.Context, id uint) error {
	return s.triggerRepo.Delete(ctx, id)
}

// TriggeredWorkflow 单个触发的工作流信息
type TriggeredWorkflow struct {
	TemplateUUID   string `json:"templateUuid"`    // 被触发的模板 UUID
	TemplateName   string `json:"templateName"`    // 被触发的模板名称
	ExecutionID    string `json:"executionId"`     // 执行 ID
	WorkflowCRName string `json:"workflowCrName"`  // Workflow CR 名称
	Success        bool   `json:"success"`         // 是否触发成功
	Error          string `json:"error,omitempty"` // 错误信息（如果失败）
}

// TriggerByTemplateVersionResponse 模板版本触发响应
type TriggerByTemplateVersionResponse struct {
	TriggeredCount int                 `json:"triggeredCount"` // 触发的工作流数量
	Message        string              `json:"message"`        // 说明信息
	Workflows      []TriggeredWorkflow `json:"workflows"`      // 触发的工作流列表
}

// TriggerByTemplateVersion 检查并通过模板版本触发工作流
// 当模板发布时，根据触发器中配置的 templateId 查找所有依赖的画板并触发它们
// 参数 templateID: 触发器配置中的 templateId（标识符，不一定是UUID格式）
func (s *TriggerService) TriggerByTemplateVersion(ctx context.Context, templateID string) (*TriggerByTemplateVersionResponse, error) {
	// 1. 通过数据库 JSON 查询直接找到所有配置了该 templateId 的画板
	templates, err := s.templateRepo.FindByTriggerTemplateID(ctx, templateID)
	if err != nil {
		return nil, fmt.Errorf("failed to find templates by trigger templateId: %w", err)
	}

	// 2. 触发所有找到的画板工作流
	var triggeredWorkflows []TriggeredWorkflow
	for _, template := range templates {
		// 使用 template_version 触发类型，记录触发来源
		executeResp, err := s.executionService.ExecuteWorkflowWithOptions(ctx, template.UUID, &ExecuteOptions{
			TriggerType: "template_version",
			TriggeredBy: fmt.Sprintf("template:%s", templateID),
		})

		workflow := TriggeredWorkflow{
			TemplateUUID: template.UUID,
			TemplateName: template.Name,
		}

		if err != nil {
			workflow.Success = false
			workflow.Error = err.Error()
		} else {
			workflow.Success = true
			workflow.ExecutionID = executeResp.ExecutionID
			workflow.WorkflowCRName = executeResp.WorkflowCRName
		}

		triggeredWorkflows = append(triggeredWorkflows, workflow)
	}

	// 3. 返回结果
	if len(triggeredWorkflows) == 0 {
		return &TriggerByTemplateVersionResponse{
			TriggeredCount: 0,
			Message:        "No templates are configured to trigger on this template ID",
			Workflows:      []TriggeredWorkflow{},
		}, nil
	}

	return &TriggerByTemplateVersionResponse{
		TriggeredCount: len(triggeredWorkflows),
		Message:        fmt.Sprintf("Triggered %d workflow(s) successfully", len(triggeredWorkflows)),
		Workflows:      triggeredWorkflows,
	}, nil
}
