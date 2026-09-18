package repository

import (
	"context"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"gorm.io/gorm"
)

// WorkflowExecutionRepository 流水线执行数据访问层
type WorkflowExecutionRepository struct {
	db *gorm.DB
}

// NewWorkflowExecutionRepository 创建执行仓库
func NewWorkflowExecutionRepository(db *gorm.DB) *WorkflowExecutionRepository {
	return &WorkflowExecutionRepository{db: db}
}

// Create 创建执行记录
func (r *WorkflowExecutionRepository) Create(ctx context.Context, execution *model.WorkflowExecution) error {
	return r.db.WithContext(ctx).Create(execution).Error
}

// GetByID 根据 ID 查询执行记录
func (r *WorkflowExecutionRepository) GetByID(ctx context.Context, id uint) (*model.WorkflowExecution, error) {
	var execution model.WorkflowExecution
	err := r.db.WithContext(ctx).
		Where("id = ?", id).
		First(&execution).Error
	if err != nil {
		return nil, err
	}
	return &execution, nil
}

// GetByCRName 根据 CR 名称查询执行记录
func (r *WorkflowExecutionRepository) GetByCRName(ctx context.Context, crName string) (*model.WorkflowExecution, error) {
	var execution model.WorkflowExecution
	err := r.db.WithContext(ctx).
		Where("workflow_cr_name = ?", crName).
		First(&execution).Error
	if err != nil {
		return nil, err
	}
	return &execution, nil
}

// ListByTemplateID 根据模板 ID 查询执行列表
func (r *WorkflowExecutionRepository) ListByTemplateID(ctx context.Context, templateID uint, page, pageSize int) ([]model.WorkflowExecution, int64, error) {
	var executions []model.WorkflowExecution
	var total int64

	query := r.db.WithContext(ctx).
		Model(&model.WorkflowExecution{}).
		Where("template_id = ?", templateID)

	// 统计总数
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	// 分页查询
	offset := (page - 1) * pageSize
	if err := query.Offset(offset).Limit(pageSize).
		Order("created_at DESC").
		Find(&executions).Error; err != nil {
		return nil, 0, err
	}

	return executions, total, nil
}

// Update 更新执行记录
func (r *WorkflowExecutionRepository) Update(ctx context.Context, execution *model.WorkflowExecution) error {
	return r.db.WithContext(ctx).Save(execution).Error
}
