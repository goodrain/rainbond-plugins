package repository

import (
	"context"

	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"gorm.io/gorm"
)

// TriggerRepository 触发器数据访问层
type TriggerRepository struct {
	db *gorm.DB
}

// NewTriggerRepository 创建触发器仓库
func NewTriggerRepository(db *gorm.DB) *TriggerRepository {
	return &TriggerRepository{db: db}
}

// Create 创建触发器
func (r *TriggerRepository) Create(ctx context.Context, trigger *model.Trigger) error {
	return r.db.WithContext(ctx).Create(trigger).Error
}

// GetByID 根据 ID 查询触发器
func (r *TriggerRepository) GetByID(ctx context.Context, id uint) (*model.Trigger, error) {
	var trigger model.Trigger
	err := r.db.WithContext(ctx).
		Where("id = ?", id).
		First(&trigger).Error
	if err != nil {
		return nil, err
	}
	return &trigger, nil
}

// ListByTemplateID 根据模板 ID 查询触发器列表
func (r *TriggerRepository) ListByTemplateID(ctx context.Context, templateID uint) ([]model.Trigger, error) {
	var triggers []model.Trigger
	err := r.db.WithContext(ctx).
		Where("template_id = ?", templateID).
		Find(&triggers).Error
	return triggers, err
}

// Update 更新触发器
func (r *TriggerRepository) Update(ctx context.Context, trigger *model.Trigger) error {
	return r.db.WithContext(ctx).Save(trigger).Error
}

// Delete 删除触发器
func (r *TriggerRepository) Delete(ctx context.Context, id uint) error {
	return r.db.WithContext(ctx).
		Delete(&model.Trigger{}, id).Error
}

// DeleteByTemplateID 删除模板的所有触发器
func (r *TriggerRepository) DeleteByTemplateID(ctx context.Context, templateID uint) error {
	return r.db.WithContext(ctx).
		Where("template_id = ?", templateID).
		Delete(&model.Trigger{}).Error
}
