package repository

import (
	"github.com/goodrain/rbd-pipeline/api/internal/model"
	"gorm.io/gorm"
)

// GrayReleaseRepository 灰度发布记录仓储
type GrayReleaseRepository interface {
	// Create 创建灰度发布记录
	Create(grayRelease *model.GrayRelease) error

	// UpdateByID 根据 ID 更新灰度发布记录
	UpdateByID(id uint, updates map[string]interface{}) error

	// GetByID 根据 ID 获取灰度发布记录
	GetByID(id uint) (*model.GrayRelease, error)

	// GetByAppIDAndDomain 根据应用 ID 和域名获取活跃的灰度发布记录
	GetByAppIDAndDomain(appID uint, domainName string) (*model.GrayRelease, error)

	// GetActiveByAppID 获取应用的所有活跃灰度发布记录
	GetActiveByAppID(appID uint) ([]model.GrayRelease, error)

	// Query 查询灰度发布记录列表
	Query(query *model.GrayReleaseQueryRequest) ([]model.GrayRelease, int64, error)

	// DeleteByID 根据 ID 删除灰度发布记录（软删除）
	DeleteByID(id uint) error

	// UpdateStatus 更新灰度发布状态
	UpdateStatus(id uint, status string) error

	// UpdateGrayRatio 更新灰度比例
	UpdateGrayRatio(id uint, grayRatio int, originalWeight, grayWeight *int) error

	// MarkAsCompleted 标记为已完成
	MarkAsCompleted(id uint) error

	// MarkAsRolledBack 标记为已回滚
	MarkAsRolledBack(id uint) error

	// MarkAsFailed 标记为失败
	MarkAsFailed(id uint, errorMessage string) error
}

// grayReleaseRepository 灰度发布记录仓储实现
type grayReleaseRepository struct {
	db *gorm.DB
}

// NewGrayReleaseRepository 创建灰度发布记录仓储
func NewGrayReleaseRepository(db *gorm.DB) GrayReleaseRepository {
	return &grayReleaseRepository{db: db}
}

// Create 创建灰度发布记录
func (r *grayReleaseRepository) Create(grayRelease *model.GrayRelease) error {
	return r.db.Create(grayRelease).Error
}

// UpdateByID 根据 ID 更新灰度发布记录
func (r *grayReleaseRepository) UpdateByID(id uint, updates map[string]interface{}) error {
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Updates(updates).Error
}

// GetByID 根据 ID 获取灰度发布记录
func (r *grayReleaseRepository) GetByID(id uint) (*model.GrayRelease, error) {
	var grayRelease model.GrayRelease
	err := r.db.Where("id = ?", id).First(&grayRelease).Error
	if err != nil {
		return nil, err
	}
	return &grayRelease, nil
}

// GetByAppIDAndDomain 根据应用 ID 和域名获取活跃的灰度发布记录
func (r *grayReleaseRepository) GetByAppIDAndDomain(appID uint, domainName string) (*model.GrayRelease, error) {
	var grayRelease model.GrayRelease
	err := r.db.Where("app_id = ? AND domain_name = ? AND status = 'active'", appID, domainName).First(&grayRelease).Error
	if err != nil {
		return nil, err
	}
	return &grayRelease, nil
}

// GetActiveByAppID 获取应用的所有活跃灰度发布记录
func (r *grayReleaseRepository) GetActiveByAppID(appID uint) ([]model.GrayRelease, error) {
	var grayReleases []model.GrayRelease
	err := r.db.Where("app_id = ? AND status = 'active'", appID).Find(&grayReleases).Error
	if err != nil {
		return nil, err
	}
	return grayReleases, nil
}

// Query 查询灰度发布记录列表
func (r *grayReleaseRepository) Query(query *model.GrayReleaseQueryRequest) ([]model.GrayRelease, int64, error) {
	var grayReleases []model.GrayRelease
	var total int64

	db := r.db.Model(&model.GrayRelease{})

	// 添加过滤条件
	if query.AppID != nil {
		db = db.Where("app_id = ?", *query.AppID)
	}
	if query.GrayAppID != nil {
		db = db.Where("gray_app_id = ?", *query.GrayAppID)
	}
	if query.TeamID != nil {
		db = db.Where("team_id = ?", *query.TeamID)
	}
	if query.RegionName != nil {
		db = db.Where("region_name = ?", *query.RegionName)
	}
	if query.Status != nil {
		db = db.Where("status = ?", *query.Status)
	}
	if query.DomainName != nil {
		db = db.Where("domain_name = ?", *query.DomainName)
	}
	if query.WorkflowName != nil {
		db = db.Where("workflow_name LIKE ?", "%"+*query.WorkflowName+"%")
	}

	// 获取总数
	if err := db.Count(&total).Error; err != nil {
		return nil, 0, err
	}

	// 排序
	orderBy := "created_at"
	if query.OrderBy != "" {
		orderBy = query.OrderBy
	}
	order := "desc"
	if query.Order != "" {
		order = query.Order
	}
	db = db.Order(orderBy + " " + order)

	// 分页
	if query.Page > 0 && query.PageSize > 0 {
		offset := (query.Page - 1) * query.PageSize
		db = db.Offset(offset).Limit(query.PageSize)
	}

	// 查询数据
	if err := db.Find(&grayReleases).Error; err != nil {
		return nil, 0, err
	}

	return grayReleases, total, nil
}

// DeleteByID 根据 ID 删除灰度发布记录（软删除）
func (r *grayReleaseRepository) DeleteByID(id uint) error {
	return r.db.Delete(&model.GrayRelease{}, id).Error
}

// UpdateStatus 更新灰度发布状态
func (r *grayReleaseRepository) UpdateStatus(id uint, status string) error {
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Update("status", status).Error
}

// UpdateGrayRatio 更新灰度比例
func (r *grayReleaseRepository) UpdateGrayRatio(id uint, grayRatio int, originalWeight, grayWeight *int) error {
	updates := map[string]interface{}{
		"gray_ratio": grayRatio,
	}
	if originalWeight != nil {
		updates["original_app_weight"] = *originalWeight
	}
	if grayWeight != nil {
		updates["gray_app_weight"] = *grayWeight
	}
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Updates(updates).Error
}

// MarkAsCompleted 标记为已完成
func (r *grayReleaseRepository) MarkAsCompleted(id uint) error {
	updates := map[string]interface{}{
		"status":       "completed",
		"gray_ratio":   100,
		"completed_at": gorm.Expr("NOW()"),
	}
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Updates(updates).Error
}

// MarkAsRolledBack 标记为已回滚
func (r *grayReleaseRepository) MarkAsRolledBack(id uint) error {
	updates := map[string]interface{}{
		"status":       "rolled_back",
		"completed_at": gorm.Expr("NOW()"),
	}
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Updates(updates).Error
}

// MarkAsFailed 标记为失败
func (r *grayReleaseRepository) MarkAsFailed(id uint, errorMessage string) error {
	updates := map[string]interface{}{
		"status":        "failed",
		"error_message": errorMessage,
		"completed_at":  gorm.Expr("NOW()"),
	}
	return r.db.Model(&model.GrayRelease{}).Where("id = ?", id).Updates(updates).Error
}
