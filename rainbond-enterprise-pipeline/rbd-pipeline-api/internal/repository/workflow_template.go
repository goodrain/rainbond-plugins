package repository

import (
	"context"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"github.com/goodrain/rbd-pipeline/api/internal/utils"
	"gorm.io/gorm"
)

// WorkflowTemplateRepository 流水线模板数据访问层
type WorkflowTemplateRepository struct {
	db *gorm.DB
}

// NewWorkflowTemplateRepository 创建模板仓库
func NewWorkflowTemplateRepository(db *gorm.DB) *WorkflowTemplateRepository {
	return &WorkflowTemplateRepository{db: db}
}

// Create 创建模板
func (r *WorkflowTemplateRepository) Create(ctx context.Context, template *model.WorkflowTemplate) error {
	return r.db.WithContext(ctx).Create(template).Error
}

// GetByUUID 根据 UUID 查询模板
func (r *WorkflowTemplateRepository) GetByUUID(ctx context.Context, uuid string) (*model.WorkflowTemplate, error) {
	var template model.WorkflowTemplate

	utils.Logger.Debugf("GetByUUID called with uuid: %s", uuid)

	err := r.db.WithContext(ctx).
		Where("uuid = ?", uuid).
		First(&template).Error
	if err != nil {
		utils.Logger.Debugf("GetByUUID failed for uuid %s: %v", uuid, err)
		return nil, err
	}

	utils.Logger.Debugf("GetByUUID success: id=%d, name=%s, uuid=%s", template.ID, template.Name, template.UUID)
	return &template, nil
}

// List 查询模板列表
func (r *WorkflowTemplateRepository) List(ctx context.Context, page, pageSize int, name string) ([]model.WorkflowTemplate, int64, error) {
	var templates []model.WorkflowTemplate
	var total int64

	query := r.db.WithContext(ctx).Model(&model.WorkflowTemplate{})

	// 名称筛选
	if name != "" {
		query = query.Where("name LIKE ?", "%"+name+"%")
	}

	// 统计总数
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	// 分页查询
	offset := (page - 1) * pageSize
	if err := query.Offset(offset).Limit(pageSize).
		Order("created_at DESC").
		Find(&templates).Error; err != nil {
		return nil, 0, err
	}

	return templates, total, nil
}

// Update 更新模板
func (r *WorkflowTemplateRepository) Update(ctx context.Context, template *model.WorkflowTemplate) error {
	return r.db.WithContext(ctx).Save(template).Error
}

// Delete 删除模板（软删除）
func (r *WorkflowTemplateRepository) Delete(ctx context.Context, uuid string) error {
	return r.db.WithContext(ctx).
		Where("uuid = ?", uuid).
		Delete(&model.WorkflowTemplate{}).Error
}

// GetByID 根据 ID 查询模板
func (r *WorkflowTemplateRepository) GetByID(ctx context.Context, id uint) (*model.WorkflowTemplate, error) {
	var template model.WorkflowTemplate
	err := r.db.WithContext(ctx).
		Where("id = ?", id).
		First(&template).Error
	if err != nil {
		return nil, err
	}
	return &template, nil
}

// GetAll 获取所有模板（用于触发器查询）
func (r *WorkflowTemplateRepository) GetAll(ctx context.Context) ([]model.WorkflowTemplate, error) {
	var templates []model.WorkflowTemplate
	err := r.db.WithContext(ctx).Find(&templates).Error
	if err != nil {
		return nil, err
	}
	return templates, nil
}

// FindByTriggerTemplateID 通过触发器中的 templateId 查找画板
// 使用 JSON 查询直接在数据库层面过滤，性能更好
func (r *WorkflowTemplateRepository) FindByTriggerTemplateID(ctx context.Context, templateID string) ([]model.WorkflowTemplate, error) {
	var templates []model.WorkflowTemplate

	// Keep the MySQL candidate filter, but use the same exact Go predicate on
	// SQLite and other dialects that do not implement JSON_SEARCH.
	query := r.db.WithContext(ctx)
	if r.db.Dialector.Name() == "mysql" {
		query = query.Where("JSON_SEARCH(triggers, 'one', ?, NULL, '$[*].config.templateId') IS NOT NULL", templateID)
	}
	err := query.Find(&templates).Error

	if err != nil {
		return nil, err
	}

	// 在应用层再次过滤，确保 type 和 enabled 都满足条件
	// （因为 JSON_SEARCH 只能搜索值，不能同时检查多个条件）
	var filteredTemplates []model.WorkflowTemplate
	for _, template := range templates {
		for _, trigger := range template.Triggers {
			if trigger.Type == "template_version" && trigger.Enabled {
				if configTemplateID, ok := trigger.Config["templateId"].(string); ok && configTemplateID == templateID {
					filteredTemplates = append(filteredTemplates, template)
					break // 找到匹配的触发器后跳出
				}
			}
		}
	}

	return filteredTemplates, nil
}
