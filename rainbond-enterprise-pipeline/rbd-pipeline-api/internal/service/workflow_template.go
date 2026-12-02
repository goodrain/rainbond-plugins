package service

import (
	"context"
	"fmt"
	"strings"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/repository"
	"github.com/goodrain/rbd-pipeline/api/pkg/k8s"
	"github.com/google/uuid"
	"gopkg.in/yaml.v3"
)

// WorkflowTemplateService 流水线模板业务逻辑层
// 负责处理流水线模板的创建、更新、查询、删除等操作
// 核心功能：
// 1. 接收画板配置（包含 stages 和 triggers）
// 2. 直接存储到 workflow_templates 表的 JSON 字段中
type WorkflowTemplateService struct {
	templateRepo *repository.WorkflowTemplateRepository // 模板数据访问
	k8sClient    *k8s.Client                            // Kubernetes 客户端（用于清理资源）
}

// NewWorkflowTemplateService 创建模板服务实例
func NewWorkflowTemplateService(
	templateRepo *repository.WorkflowTemplateRepository,
	k8sClient *k8s.Client,
) *WorkflowTemplateService {
	return &WorkflowTemplateService{
		templateRepo: templateRepo,
		k8sClient:    k8sClient,
	}
}

// CreateTemplateRequest 创建模板请求（画板配置）
// 前端画板提交的完整配置，包含流水线主体和触发器配置
type CreateTemplateRequest struct {
	Name        string          `json:"name" yaml:"name" binding:"required"`     // 模板名称
	Description string          `json:"description" yaml:"description"`          // 模板描述
	Stages      []model.Stage   `json:"stages" yaml:"stages" binding:"required"` // 阶段配置
	Triggers    []model.Trigger `json:"triggers" yaml:"triggers"`                // 触发器配置（直接存储在模板中）
}

// UpdateTemplateRequest 更新模板请求
// 使用指针类型支持部分更新：未传递的字段保持原值
type UpdateTemplateRequest struct {
	Name        *string         `json:"name"`        // 模板名称（可选）
	Description *string         `json:"description"` // 模板描述（可选）
	Stages      []model.Stage   `json:"stages"`      // 阶段配置（可选）
	Triggers    []model.Trigger `json:"triggers"`    // 触发器配置（可选）
}

// CreateTemplate 创建流水线模板（画板配置）
func (s *WorkflowTemplateService) CreateTemplate(ctx context.Context, req *CreateTemplateRequest) (*model.WorkflowTemplate, error) {
	// 生成 UUID（32 位，去掉 `-`）
	templateUUID := strings.ReplaceAll(uuid.New().String(), "-", "")

	// 创建模板（包含 stages 和 triggers）
	template := &model.WorkflowTemplate{
		UUID:        templateUUID,
		Name:        req.Name,
		Description: req.Description,
		Stages:      req.Stages,
		Triggers:    req.Triggers,
	}

	if err := normalizeAndValidateTemplate(template); err != nil {
		return nil, err
	}

	if err := s.templateRepo.Create(ctx, template); err != nil {
		return nil, fmt.Errorf("failed to create template: %w", err)
	}

	return template, nil
}

// GetTemplate 获取模板详情
func (s *WorkflowTemplateService) GetTemplate(ctx context.Context, uuid string) (*model.WorkflowTemplate, error) {
	return s.templateRepo.GetByUUID(ctx, uuid)
}

// ListTemplates 查询模板列表
func (s *WorkflowTemplateService) ListTemplates(ctx context.Context, page, pageSize int, name string) ([]model.WorkflowTemplate, int64, error) {
	if page <= 0 {
		page = 1
	}
	if pageSize <= 0 {
		pageSize = 20
	}
	return s.templateRepo.List(ctx, page, pageSize, name)
}

// UpdateTemplate 更新模板（画板配置）
// 支持部分更新：只更新传递的字段，未传递的字段保持原值
func (s *WorkflowTemplateService) UpdateTemplate(ctx context.Context, uuid string, req *UpdateTemplateRequest) error {
	// 查询现有模板
	template, err := s.templateRepo.GetByUUID(ctx, uuid)
	if err != nil {
		return fmt.Errorf("template not found: %w", err)
	}

	// 部分更新：只更新传递的字段
	if req.Name != nil {
		template.Name = *req.Name
	}
	if req.Description != nil {
		template.Description = *req.Description
	}
	if req.Stages != nil {
		template.Stages = req.Stages
	}
	if req.Triggers != nil {
		template.Triggers = req.Triggers
	}

	if err := normalizeAndValidateTemplate(template); err != nil {
		return err
	}

	if err := s.templateRepo.Update(ctx, template); err != nil {
		return fmt.Errorf("failed to update template: %w", err)
	}

	return nil
}

// DeleteTemplate 删除模板
func (s *WorkflowTemplateService) DeleteTemplate(ctx context.Context, uuid string) error {
	// 1. 先清理 Kubernetes 资源（Job 和 Workflow CR）
	if err := s.cleanupKubernetesResources(ctx, uuid); err != nil {
		// 清理失败仅记录日志，不阻断删除流程
		fmt.Printf("Warning: failed to cleanup k8s resources for template %s: %v\n", uuid, err)
	}

	// 2. 删除数据库记录
	return s.templateRepo.Delete(ctx, uuid)
}

// cleanupKubernetesResources 清理模板相关的所有 Kubernetes 资源
func (s *WorkflowTemplateService) cleanupKubernetesResources(ctx context.Context, templateUUID string) error {
	// Workflow CR 名称格式：wf-{8位uuid}-{timestamp}
	// 提取前 8 位作为前缀
	prefix := templateUUID
	if len(templateUUID) > 8 {
		prefix = templateUUID[:8]
	}
	workflowPrefix := fmt.Sprintf("wf-%s", prefix)

	// 删除所有匹配的 Workflow CR（会级联删除关联的 Job）
	if err := s.k8sClient.DeleteWorkflowsByPrefix(ctx, workflowPrefix); err != nil {
		return fmt.Errorf("failed to delete workflows: %w", err)
	}

	return nil
}

// ImportFromYAML 从 YAML 导入模板
func (s *WorkflowTemplateService) ImportFromYAML(ctx context.Context, yamlData []byte) (*model.WorkflowTemplate, error) {
	req, err := decodeTemplateYAML(yamlData)
	if err != nil {
		return nil, err
	}

	return s.CreateTemplate(ctx, req)
}

// ExportToYAML 导出模板为 YAML（包含触发器配置）
func (s *WorkflowTemplateService) ExportToYAML(ctx context.Context, uuid string) ([]byte, error) {
	// 查询模板（已包含 triggers）
	template, err := s.templateRepo.GetByUUID(ctx, uuid)
	if err != nil {
		return nil, fmt.Errorf("template not found: %w", err)
	}

	// 构建导出数据
	exportData := map[string]interface{}{
		"name":        template.Name,
		"description": template.Description,
		"stages":      template.Stages,
		"triggers":    template.Triggers,
	}

	return yaml.Marshal(exportData)
}
